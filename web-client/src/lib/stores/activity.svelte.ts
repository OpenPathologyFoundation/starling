import { browser } from '$app/environment';
import { goto } from '$app/navigation';
import { ACTIVITY_REGISTRY } from '$lib/activity-registry';
import { csrfHeaders } from '$lib/csrf';
import type {
	ActivityContext,
	ActivityDefinition,
	ActivityInstance,
	PendingCaseSwitch,
	ReportActivityContext,
	ViewerActivityContext,
} from '$lib/types/activity';
import { ReportBridge } from '$lib/report-bridge';
import { ViewerBridge } from '$lib/viewer-bridge';
import type { ReportLaunchConfig } from '$lib/types/report-bridge';
import type { ViewerHelloPayload, ViewerLaunchConfig, ViewerMode } from '$lib/types/viewer-bridge';

const VIEWER_ACTIVITY_ID = 'pelican-viewer';

/** Survives a reload and says only that a viewer was open. No case, user or token. */
const VIEWER_OPEN_KEY = 'starling.viewer-open';

export function viewerWasOpen(): boolean {
	return browser && sessionStorage.getItem(VIEWER_OPEN_KEY) !== null;
}

interface TokenResponse {
	accessToken: string;
	tokenType: string;
	expiresInSeconds: number;
	starlingAuthzVersion: string;
}

function createEmptyActivity(activityId: string): ActivityInstance {
	return {
		activityId,
		status: 'idle',
		caseId: null,
		accession: null,
		bridge: null,
		moduleState: {},
		lastError: null,
		visible: false,
		launchConfig: undefined,
	};
}

class ActivityStore {
	activities = $state<Record<string, ActivityInstance>>({});
	private resumingViewer = false;

	getActivity(activityId: string): ActivityInstance | null {
		return this.activities[activityId] ?? null;
	}

	register(activityId: string, activity: ActivityInstance): void {
		this.activities = {
			...this.activities,
			[activityId]: activity,
		};
	}

	update(activityId: string, patch: Partial<ActivityInstance>): void {
		const current = this.getActivity(activityId) ?? createEmptyActivity(activityId);
		this.activities = {
			...this.activities,
			[activityId]: {
				...current,
				...patch,
				moduleState: patch.moduleState ?? current.moduleState,
			},
		};
	}

	async launchActivity(activityId: string, context: ActivityContext): Promise<void> {
		if (!browser) return;

		const definition = ACTIVITY_REGISTRY[activityId];
		if (!definition) {
			throw new Error(`Unknown activity: ${activityId}`);
		}

		if (definition.type === 'internal') {
			await goto(definition.caseScoped ? `${definition.path}/${context.accession}` : definition.path);
			return;
		}

		switch (definition.bridge) {
			case 'viewer':
				await this.launchViewerActivity(definition, context as ViewerActivityContext);
				return;
			case 'report':
				await this.launchReportActivity(definition, context as ReportActivityContext);
				return;
			default:
				throw new Error(`Unsupported bridge for activity: ${activityId}`);
		}
	}

	focusActivity(activityId: string, focused: boolean): void {
		const activity = this.getActivity(activityId);
		if (!activity?.bridge || activity.status !== 'connected') return;
		activity.bridge.sendFocusState(focused ? 'active' : 'blurred');
	}

	setFocus(activityId: string | null): void {
		for (const [id, activity] of Object.entries(this.activities)) {
			if (!activity.bridge || activity.status !== 'connected') continue;
			activity.bridge.sendFocusState(activityId === id ? 'active' : 'blurred');
		}
	}

	sendCaseChange(activityId: string, caseId: string, accession: string): void {
		const activity = this.getActivity(activityId);
		if (!activity?.bridge || activity.status !== 'connected') return;
		if (activityId === 'pelican-viewer') {
			this.switchViewerCase(activity, caseId, accession);
			return;
		}
		activity.bridge.sendContextUpdate('case', { caseId, accession });
		this.update(activityId, {
			caseId,
			accession,
			lastError: null,
		});
	}

	/** The activity keeps the case the viewer last confirmed until it confirms the new one. */
	private switchViewerCase(viewer: ActivityInstance, caseId: string, accession: string): void {
		const pending = viewer.moduleState.caseSwitch;
		if (pending?.caseId === caseId && !pending.overdue) return;
		this.update(viewer.activityId, {
			moduleState: { ...viewer.moduleState, caseSwitch: { caseId, accession, overdue: false } },
			lastError: null,
			visible: true,
		});
		(viewer.bridge as ViewerBridge).sendCaseChange(caseId, accession);
	}

	attachIframeTarget(activityId: string, targetWindow: Window | null): void {
		const activity = this.getActivity(activityId);
		if (!activity?.bridge || !targetWindow || !activity.launchConfig) return;
		if (activity.status === 'connected') return;

		activity.bridge.attachToTarget(activity.launchConfig as any, targetWindow, {
			ownsTargetWindow: false,
			trackWindowClosed: false,
		});
	}

	closeActivity(activityId: string): void {
		const activity = this.getActivity(activityId);
		if (!activity) return;
		activity.bridge?.close();
		this.update(activityId, {
			status: 'closed',
			caseId: null,
			accession: null,
			moduleState: {},
			lastError: null,
			visible: false,
			launchConfig: undefined,
		});
	}

	/** Sign-out: end the viewer, which then hides the slides. Resolves once its audit events were sent. */
	async endViewerSession(): Promise<void> {
		await (this.getActivity(VIEWER_ACTIVITY_ID)?.bridge as ViewerBridge | null | undefined)?.endSession();
	}

	/**
	 * Take back a viewer that said hello. The viewer keeps the case it is
	 * showing, and this store follows it; a reconnect never changes the case.
	 */
	async resumeViewer(viewerWindow: Window, hello: ViewerHelloPayload): Promise<void> {
		const existing = this.getActivity(VIEWER_ACTIVITY_ID);
		if (existing?.status === 'launching') return;

		if (existing?.status === 'connected') {
			const bridge = existing.bridge as ViewerBridge;
			if (!bridge.isAttachedTo(viewerWindow)) return;
			bridge.confirmConnection(hello.caseId, hello.accession);
			return;
		}

		if (this.resumingViewer) return;
		this.resumingViewer = true;
		try {
			const token = await this.mintToken();
			// The user may have launched a viewer, or closed this one, in the meantime
			const status = this.getActivity(VIEWER_ACTIVITY_ID)?.status;
			if (!token || viewerWindow.closed || status === 'launching' || status === 'connected') return;

			const bridge = this.createViewerBridge(VIEWER_ACTIVITY_ID);
			this.register(VIEWER_ACTIVITY_ID, {
				...createEmptyActivity(VIEWER_ACTIVITY_ID),
				caseId: hello.caseId,
				accession: hello.accession,
				bridge,
				moduleState: { mode: hello.mode, slideCount: hello.slideCount },
				visible: true,
			});
			bridge.resume(
				{
					token,
					caseId: hello.caseId,
					accession: hello.accession,
					viewerUrl: ACTIVITY_REGISTRY[VIEWER_ACTIVITY_ID].path,
					viewerOrigin: window.location.origin,
					tileServerUrl: '/tiles',
					sessionServiceUrl: '/ws',
					userId: hello.userId,
					mode: hello.mode,
				},
				viewerWindow,
			);
		} finally {
			this.resumingViewer = false;
		}
	}

	destroyAll(): void {
		for (const [activityId, activity] of Object.entries(this.activities)) {
			activity.bridge?.destroy();
			this.update(activityId, {
				status: 'closed',
				caseId: null,
				accession: null,
				bridge: null,
				moduleState: {},
				lastError: null,
				visible: false,
				launchConfig: undefined,
			});
		}
	}

	private async launchViewerActivity(definition: ActivityDefinition, context: ViewerActivityContext): Promise<void> {
		const activityId = definition.id;
		const existing = this.getActivity(activityId);
		const requestedMode = context.mode ?? 'clinical';

		if (existing?.bridge && existing.status === 'connected') {
			const currentMode = (existing.moduleState.mode as ViewerActivityContext['mode']) ?? 'clinical';
			if (currentMode !== requestedMode) {
				existing.bridge.close();
				existing.bridge.destroy();
				this.register(activityId, createEmptyActivity(activityId));
			} else if (existing.caseId === context.caseId && !existing.moduleState.caseSwitch) {
				this.setFocus(activityId);
				return;
			} else {
				this.switchViewerCase(existing, context.caseId, context.accession);
				return;
			}
		}

		if (existing?.status === 'launching') return;

		const token = await this.mintToken();
		if (!token) {
			this.update(activityId, {
				lastError: { code: 'TOKEN_MINT_FAILED', message: 'Failed to obtain viewer token' },
			});
			return;
		}

		// An open viewer may have reconnected while the token was on its way.
		// Launching now would replace its case without asking.
		if (this.getActivity(activityId)?.status === 'connected') return;

		const bridge = this.createViewerBridge(activityId);

		this.register(activityId, {
			activityId,
			status: 'idle',
			caseId: context.caseId,
			accession: context.accession,
			bridge,
			moduleState: {
				mode: requestedMode,
				slideCount: undefined,
			},
			lastError: null,
			visible: true,
			launchConfig: undefined,
		});

		bridge.launch({
			token,
			caseId: context.caseId,
			accession: context.accession,
			viewerUrl: definition.path,
			viewerOrigin: window.location.origin,
			tileServerUrl: context.tileServerUrl,
			sessionServiceUrl: context.sessionServiceUrl,
			userId: context.userId,
			mode: requestedMode,
		});
	}

	private setCaseSwitch(activityId: string, caseSwitch: PendingCaseSwitch | undefined): void {
		const current = this.getActivity(activityId) ?? createEmptyActivity(activityId);
		this.update(activityId, { moduleState: { ...current.moduleState, caseSwitch } });
	}

	private createViewerBridge(activityId: string): ViewerBridge {
		const bridge = new ViewerBridge({
			mintToken: () => this.mintToken(),
		});

		bridge.on('stateChange', (status) => {
			this.update(activityId, { status });
			if (status === 'connected') sessionStorage.setItem(VIEWER_OPEN_KEY, '1');
			if (status === 'closed') {
				sessionStorage.removeItem(VIEWER_OPEN_KEY);
				this.setCaseSwitch(activityId, undefined);
			}
		});
		bridge.on('caseShown', ({ caseId, accession }) => {
			const current = this.getActivity(activityId) ?? createEmptyActivity(activityId);
			const slideCount = current.caseId === caseId ? current.moduleState.slideCount : undefined;
			this.update(activityId, {
				caseId,
				accession,
				moduleState: { ...current.moduleState, slideCount, caseSwitch: undefined },
			});
		});
		bridge.on('caseSwitchOverdue', (request) => {
			this.setCaseSwitch(activityId, { ...request, overdue: true });
		});
		bridge.on('caseLoaded', (data) => {
			const current = this.getActivity(activityId) ?? createEmptyActivity(activityId);
			this.update(activityId, {
				moduleState: {
					...current.moduleState,
					slideCount: data.slideCount,
				},
				lastError: null,
			});
		});
		bridge.on('viewerError', (lastError) => {
			this.update(activityId, { lastError });
		});

		return bridge;
	}

	private async launchReportActivity(definition: ActivityDefinition, context: ReportActivityContext): Promise<void> {
		const activityId = definition.id;
		const existing = this.getActivity(activityId);

		if (existing?.bridge && existing.status === 'connected') {
			if (existing.caseId === context.caseId) {
				this.update(activityId, { visible: true });
				return;
			}

			existing.bridge.sendContextUpdate('case', {
				caseId: context.caseId,
				accession: context.accession,
				role: context.role,
			});
			this.update(activityId, {
				caseId: context.caseId,
				accession: context.accession,
				moduleState: {
					...existing.moduleState,
					isDirty: false,
				},
				lastError: null,
				visible: true,
			});
			return;
		}

		const token = await this.mintToken();
		if (!token) {
			this.update(activityId, {
				lastError: { code: 'TOKEN_MINT_FAILED', message: 'Failed to obtain report token' },
			});
			return;
		}

		const bridge = new ReportBridge();
		bridge.on('stateChange', (status) => {
			this.update(activityId, { status });
		});
		bridge.on('stateUpdate', (data) => {
			const current = this.getActivity(activityId) ?? createEmptyActivity(activityId);
			this.update(activityId, {
				moduleState: {
					...current.moduleState,
					[data.key]: data.value,
				},
			});
		});
		bridge.on('reportError', (lastError) => {
			this.update(activityId, { lastError });
		});
		bridge.on('reportFinalized', () => {
			const current = this.getActivity(activityId) ?? createEmptyActivity(activityId);
			this.update(activityId, {
				moduleState: {
					...current.moduleState,
					isDirty: false,
					status: 'finalized',
				},
			});
		});

		const launchConfig: ReportLaunchConfig = {
			token,
			caseId: context.caseId,
			accession: context.accession,
			userId: context.userId,
			reportUrl: definition.path,
			reportOrigin: window.location.origin,
			role: context.role,
		};

		this.register(activityId, {
			activityId,
			status: 'idle',
			caseId: context.caseId,
			accession: context.accession,
			bridge,
			moduleState: {
				isDirty: false,
				status: 'draft',
			},
			lastError: null,
			visible: true,
			launchConfig,
		});
	}

	private async mintToken(): Promise<string | null> {
		try {
			const res = await fetch('/auth/token', {
				method: 'POST',
				credentials: 'include',
				headers: csrfHeaders(),
			});
			if (!res.ok) {
				console.error('[ActivityStore] Token mint failed:', res.status);
				return null;
			}
			const data: TokenResponse = await res.json();
			return data.accessToken;
		} catch (error) {
			console.error('[ActivityStore] Token mint error:', error);
			return null;
		}
	}
}

export const activityStore = new ActivityStore();
