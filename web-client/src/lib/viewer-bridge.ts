/**
 * Viewer Bridge — Orchestrator Side
 *
 * Manages the communication channel between the Starling orchestrator
 * and the digital-viewer window via postMessage.
 */

import { env } from '$env/dynamic/public';
import { ModuleBridge } from './bridges/module-bridge';
import type { ModuleBridgeEventMap } from './types/module-bridge';
import type {
	BridgeMessage,
	InitPayload,
	OrchestratorMessage,
	ViewerAuditEvent,
	ViewerLaunchConfig,
	ViewerMessage,
} from './types/viewer-bridge';

export type ViewerBridgeState = 'idle' | 'launching' | 'connected' | 'closed';

export interface ViewerBridgeEvents extends ModuleBridgeEventMap<ViewerAuditEvent> {
	/** The viewer said which case it shows */
	caseShown: (data: { caseId: string; accession: string }) => void;
	/** The viewer did not confirm a case switch, not even when asked again */
	caseSwitchOverdue: (data: { caseId: string; accession: string }) => void;
	caseLoaded: (data: { caseId: string; slideCount: number }) => void;
	viewerError: (data: { code: string; message: string }) => void;
}

const AUDIT_ENDPOINT = '/api/viewer-events';

/** How long the viewer has to confirm a case switch; it is asked twice (SYS-OVI-011) */
const CASE_SWITCH_TIMEOUT_MS = 5000;

export class ViewerBridge extends ModuleBridge<
	ViewerLaunchConfig,
	ViewerMessage,
	ViewerAuditEvent,
	ViewerBridgeEvents
> {
	/** The case switch the viewer has yet to confirm */
	private pendingSwitch: { caseId: string; accession: string; overdue: boolean } | null = null;
	private switchTimer: ReturnType<typeof setTimeout> | null = null;

	constructor(options?: { mintToken?: () => Promise<string | null> }) {
		super({
			mintToken: options?.mintToken,
			auditEndpoint: AUDIT_ENDPOINT,
		});
		this.on('stateChange', (state) => {
			if (state !== 'connected') this.clearPendingSwitch();
		});
	}

	/** Take over a viewer window that is already open and showing `config.caseId` */
	resume(config: ViewerLaunchConfig, viewerWindow: Window): void {
		this.resumeTarget(config, viewerWindow, this.buildReconnectMessage(config));
	}

	/** Answer a viewer that lost touch while this bridge still holds its window */
	confirmConnection(caseId: string, accession: string): void {
		if (this.state !== 'connected' || !this.config) return;
		if (!this.noteShownCase(caseId, accession)) return;
		this.sendToModule(this.buildReconnectMessage(this.config));
	}

	isAttachedTo(viewerWindow: unknown): boolean {
		return this.moduleWindow !== null && this.moduleWindow === viewerWindow;
	}

	/** Ask an open viewer to change case. `caseShown` follows when it did, `caseSwitchOverdue` if it stays silent. */
	sendCaseChange(caseId: string, accession: string): void {
		if (this.state !== 'connected') return;
		// Keep the config current: it is sent again if the viewer window is reloaded
		if (this.config) this.config = { ...this.config, caseId, accession };
		this.clearPendingSwitch();
		this.pendingSwitch = { caseId, accession, overdue: false };
		this.requestSwitch(caseId, accession, 2);
	}

	private requestSwitch(caseId: string, accession: string, attempts: number): void {
		this.sendToModule({
			type: 'orchestrator:case-change',
			payload: { caseId, accession },
		});
		this.switchTimer = setTimeout(() => {
			if (attempts > 1) {
				this.requestSwitch(caseId, accession, attempts - 1);
				return;
			}
			if (this.pendingSwitch) this.pendingSwitch.overdue = true;
			this.emit('caseSwitchOverdue', { caseId, accession });
		}, CASE_SWITCH_TIMEOUT_MS);
	}

	private clearPendingSwitch(): void {
		if (this.switchTimer) clearTimeout(this.switchTimer);
		this.switchTimer = null;
		this.pendingSwitch = null;
	}

	/**
	 * The viewer names the case it shows. While a switch is under way, a message
	 * about another case is older than the switch and is ignored.
	 */
	private noteShownCase(caseId: string, accession: string): boolean {
		if (this.pendingSwitch && !this.pendingSwitch.overdue && this.pendingSwitch.caseId !== caseId) return false;
		this.clearPendingSwitch();
		if (this.config) this.config = { ...this.config, caseId, accession };
		this.emit('caseShown', { caseId, accession });
		return true;
	}

	/** `viewer:case-loaded` has no accession: only a case found in the viewer's own search is unknown here */
	private accessionOf(caseId: string): string {
		return this.config?.caseId === caseId ? this.config.accession : caseId;
	}

	protected getModuleUrl(config: ViewerLaunchConfig): string {
		return config.viewerUrl;
	}

	protected getModuleOrigin(config: ViewerLaunchConfig): string {
		return config.viewerOrigin;
	}

	protected getWindowName(): string {
		return 'starling-viewer';
	}

	protected isModuleMessage(message: unknown): message is ViewerMessage {
		return !!message && typeof message === 'object' && 'type' in message && typeof (message as BridgeMessage).type === 'string' && (message as BridgeMessage).type.startsWith('viewer:');
	}

	protected isReadyMessage(message: ViewerMessage): boolean {
		return message.type === 'viewer:ready';
	}

	protected buildInitMessage(config: ViewerLaunchConfig): OrchestratorMessage {
		const initPayload: InitPayload = {
			token: config.token,
			caseId: config.caseId,
			accession: config.accession,
			tileServerUrl: config.tileServerUrl,
			sessionServiceUrl: config.sessionServiceUrl,
			userId: config.userId,
			orchestratorOrigin: window.location.origin,
			auditEndpoint: AUDIT_ENDPOINT,
			mode: config.mode,
			// An estimate that is not validated: only where the installation asks for it
			focusMap: env.PUBLIC_FOCUS_MAP === 'true',
		};

		return { type: 'orchestrator:init', payload: initPayload };
	}

	private buildReconnectMessage(config: ViewerLaunchConfig): OrchestratorMessage {
		return {
			type: 'orchestrator:reconnect',
			payload: {
				token: config.token,
				caseId: config.caseId,
				accession: config.accession,
				userId: config.userId,
				auditEndpoint: AUDIT_ENDPOINT,
			},
		};
	}

	/** The server refuses records of another user than the one who is signed in */
	protected override getAuditRequestBody(events: ViewerAuditEvent[]): unknown {
		return { userId: this.config?.userId, events };
	}

	/** The viewer keeps its records until they are stored (SYS-OVI-027) */
	protected override handleAuditStored(events: ViewerAuditEvent[]): void {
		const eventIds = events.flatMap((event) => event.eventId ?? []);
		if (eventIds.length) this.sendToModule({ type: 'orchestrator:audit-ack', payload: { eventIds } });
	}

	protected handleLaunchFailure(): void {
		console.error('[ViewerBridge] Failed to open viewer window — popup blocked?');
	}

	protected handleModuleMessage(message: ViewerMessage): void {
		switch (message.type) {
			case 'viewer:heartbeat-ack':
				break;
			case 'viewer:case-change-ack':
				this.noteShownCase(message.payload.caseId, message.payload.accession);
				break;
			case 'viewer:case-loaded':
				if (!this.noteShownCase(message.payload.caseId, this.accessionOf(message.payload.caseId))) break;
				this.emit('caseLoaded', message.payload);
				break;
			case 'viewer:error':
				this.emit('viewerError', message.payload);
				break;
			case 'viewer:audit-event':
				this.handleAuditEvent(message.payload);
				break;
			case 'viewer:ready':
			case 'viewer:hello': // answered by viewerReconnect, which also hears windows without a bridge
				break;
		}
	}

	protected override sendToModule(message: OrchestratorMessage): void {
		super.sendToModule(message);
	}
}
