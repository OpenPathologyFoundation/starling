/**
 * Finds a viewer window that was open before this page loaded.
 *
 * A reload drops our reference to the viewer, but the viewer keeps its own
 * reference to us (`window.opener`). So we ask, and the viewer answers with
 * `viewer:hello`, which brings its window back to us. A viewer that has lost
 * touch also says hello without being asked.
 */

import { browser } from '$app/environment';
import { activityStore, viewerWasOpen } from '$lib/stores/activity.svelte';
import { VIEWER_CHANNEL, type ViewerHelloPayload } from '$lib/types/viewer-bridge';

/** How long Launch Viewer waits for a viewer that was open before the reload */
const LOOK_FOR_MS = 3000;
const ASK_EVERY_MS = 1000;

function isHello(data: unknown): data is { type: 'viewer:hello'; payload: ViewerHelloPayload } {
	const message = data as { type?: unknown; payload?: Partial<ViewerHelloPayload> } | null;
	const hello = message?.payload;
	return (
		message?.type === 'viewer:hello' &&
		typeof hello?.caseId === 'string' &&
		hello.caseId !== '' &&
		typeof hello.accession === 'string' &&
		typeof hello.userId === 'string' &&
		(hello.mode === 'clinical' || hello.mode === 'educational')
	);
}

export class ViewerReconnect {
	private done = $state(false);
	/** Whether a viewer was open in this tab before the page loaded */
	private expected = viewerWasOpen();
	private userId: string | null = null;
	private signedOut = false;
	private channel: BroadcastChannel | null = null;
	private timers: ReturnType<typeof setTimeout>[] = [];
	private onMessage: ((event: MessageEvent) => void) | null = null;
	private finish: () => void = () => {};
	private finished = new Promise<void>((resolve) => {
		this.finish = resolve;
	});

	/** True while Launch Viewer has to wait */
	get isLooking(): boolean {
		return this.expected && !this.done;
	}

	/** Resolves when it is safe to launch: the viewer is back, or there is none */
	settled(): Promise<void> {
		return this.finished;
	}

	/** Look for this user's viewer, and keep answering viewers from now on */
	look(userId: string): void {
		if (!browser || this.userId === userId) return;
		this.userId = userId;
		this.signedOut = false;
		this.listen();
		this.ask();

		if (!this.expected) {
			this.settle();
			return;
		}
		for (let t = ASK_EVERY_MS; t < LOOK_FOR_MS; t += ASK_EVERY_MS) {
			this.timers.push(setTimeout(() => !this.done && this.ask(), t));
		}
		this.timers.push(setTimeout(() => this.settle(), LOOK_FOR_MS));
	}

	/** Nobody is signed in: end any viewer this tab opened */
	endOpenViewers(): void {
		if (!browser) return;
		this.userId = null;
		this.signedOut = true;
		this.listen();
		this.ask();
	}

	stop(): void {
		if (this.onMessage) window.removeEventListener('message', this.onMessage);
		this.onMessage = null;
		this.channel?.close();
		this.channel = null;
		this.timers.forEach(clearTimeout);
		this.timers = [];
	}

	private listen(): void {
		if (this.onMessage) return;
		this.onMessage = (event) => void this.handleMessage(event);
		window.addEventListener('message', this.onMessage);
		if (typeof BroadcastChannel !== 'undefined') this.channel = new BroadcastChannel(VIEWER_CHANNEL);
	}

	private ask(): void {
		this.channel?.postMessage({ type: 'orchestrator:looking' });
	}

	private settle(): void {
		this.done = true;
		this.finish();
	}

	private async handleMessage(event: MessageEvent): Promise<void> {
		if (event.origin !== window.location.origin || !event.source || !isHello(event.data)) return;
		const viewerWindow = event.source as Window;
		const hello = event.data.payload;

		if (this.signedOut || hello.userId !== this.userId) {
			viewerWindow.postMessage({ type: 'orchestrator:logout', payload: {} }, event.origin);
			return;
		}

		await activityStore.resumeViewer(viewerWindow, hello);
		if (activityStore.getActivity('pelican-viewer')?.status === 'connected') this.settle();
	}
}

export const viewerReconnect = new ViewerReconnect();
