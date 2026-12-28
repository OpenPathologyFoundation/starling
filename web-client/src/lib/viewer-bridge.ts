/**
 * Viewer Bridge — Orchestrator Side
 *
 * Manages the communication channel between the Starling orchestrator
 * and the digital-viewer window via postMessage.
 */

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
	caseLoaded: (data: { caseId: string; slideCount: number }) => void;
	viewerError: (data: { code: string; message: string }) => void;
}

export class ViewerBridge extends ModuleBridge<
	ViewerLaunchConfig,
	ViewerMessage,
	ViewerAuditEvent,
	ViewerBridgeEvents
> {
	constructor(options?: { mintToken?: () => Promise<string | null> }) {
		super({
			mintToken: options?.mintToken,
			auditEndpoint: '/api/viewer-events',
		});
	}

	/** Take over a viewer window that is already open and showing `config.caseId` */
	resume(config: ViewerLaunchConfig, viewerWindow: Window): void {
		this.resumeTarget(config, viewerWindow, this.buildReconnectMessage(config));
	}

	/** Answer a viewer that lost touch while this bridge still holds its window */
	confirmConnection(caseId: string, accession: string): void {
		if (this.state !== 'connected' || !this.config) return;
		this.config = { ...this.config, caseId, accession };
		this.sendToModule(this.buildReconnectMessage(this.config));
	}

	isAttachedTo(viewerWindow: unknown): boolean {
		return this.moduleWindow !== null && this.moduleWindow === viewerWindow;
	}

	/** Send a case change to an already-open viewer */
	sendCaseChange(caseId: string, accession: string): void {
		if (this.state !== 'connected') return;
		// Keep the config current: it is sent again if the viewer window is reloaded
		if (this.config) this.config = { ...this.config, caseId, accession };
		this.sendToModule({
			type: 'orchestrator:case-change',
			payload: { caseId, accession },
		});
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
			mode: config.mode,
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
			},
		};
	}

	protected handleLaunchFailure(): void {
		console.error('[ViewerBridge] Failed to open viewer window — popup blocked?');
	}

	protected handleModuleMessage(message: ViewerMessage): void {
		switch (message.type) {
			case 'viewer:heartbeat-ack':
				break;
			case 'viewer:case-loaded':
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
