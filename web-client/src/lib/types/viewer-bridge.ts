import type { BaseInitPayload, ModuleAuditEvent } from '@starling/module-protocol';
import type { ModuleLaunchConfig } from './module-bridge';

/**
 * Viewer Bridge Message Protocol
 *
 * Defines the typed postMessage protocol between the orchestrator
 * (Starling web-client) and the viewer (digital-viewer) windows.
 *
 * Security: All messages are validated by origin before processing.
 */

// ============ Orchestrator → Viewer Messages ============

/** Viewer mode — determines DX features, case source, and visual context */
export type ViewerMode = 'clinical' | 'educational';

/** Initialization payload sent after viewer signals ready */
export interface InitPayload extends BaseInitPayload {
	/** Case identifier to load */
	caseId: string;
	/** Accession number */
	accession: string;
	/** Tile server base URL (e.g., '/tiles' behind proxy, or full URL) */
	tileServerUrl: string;
	/** Session awareness WebSocket URL (e.g., '/ws' behind proxy) */
	sessionServiceUrl: string;
	/** Viewer mode — clinical enables DX mode, educational disables it */
	mode?: ViewerMode;
	/**
	 * Tells the viewer that audit events are confirmed with `orchestrator:audit-ack`
	 * once stored, and where to deliver what is still unconfirmed when it closes.
	 */
	auditEndpoint?: string;
	/** The viewer offers the StrixQC focus map (SYS-FMP-004) */
	focusMap?: boolean;
}

/** Audit event reported by the viewer: about a case, never about a slide (SYS-AUD-004) */
export interface ViewerAuditEvent extends ModuleAuditEvent {
	/** Given by the viewer; the same record sent twice is stored once. Older viewers send none. */
	eventId?: string;
	/** Event type */
	eventType: 'VIEWER_CASE_OPENED' | 'VIEWER_CASE_CLOSED' | 'VIEWER_ANNOTATION_CREATED';
	/** Case identifier */
	caseId: string;
	/** Accession number */
	accessionNumber: string;
	/** When the event occurred (ISO 8601) */
	occurredAt: string;
	/** Additional event-specific metadata */
	metadata?: Record<string, unknown>;
}

/** Sent by a viewer that is looking for the orchestrator it lost. No patient name and no token. */
export interface ViewerHelloPayload {
	/** Version of this message */
	protocolVersion: string;
	/** Case the viewer is showing */
	caseId: string;
	/** Accession number of that case */
	accession: string;
	/** User the viewer was opened for */
	userId: string;
	/** Viewer mode */
	mode: ViewerMode;
	/** Slides in the case, once it is loaded */
	slideCount?: number;
}

/** Answer to `viewer:hello`. The viewer accepts it only for its own case and user. */
export interface ReconnectPayload {
	token: string;
	caseId: string;
	accession: string;
	userId: string;
	/** See InitPayload */
	auditEndpoint?: string;
}

/**
 * Same-origin BroadcastChannel on which the orchestrator asks open viewers to
 * say hello. It carries `{ type: 'orchestrator:looking' }` and no data.
 */
export const VIEWER_CHANNEL = 'starling-viewer';

/** Messages sent from orchestrator to viewer */
export type OrchestratorMessage =
	| { type: 'orchestrator:init'; payload: InitPayload }
	| { type: 'orchestrator:reconnect'; payload: ReconnectPayload }
	| { type: 'orchestrator:token-refresh'; payload: { token: string } }
	| { type: 'orchestrator:case-change'; payload: { caseId: string; accession: string } }
	| { type: 'orchestrator:audit-ack'; payload: { eventIds: string[] } }
	| { type: 'orchestrator:focus'; payload: { state: 'active' | 'blurred' } }
	| { type: 'orchestrator:logout'; payload: Record<string, never> }
	| { type: 'orchestrator:heartbeat'; payload: { timestamp: number } };

/** Messages sent from viewer to orchestrator */
export type ViewerMessage =
	| { type: 'viewer:ready'; payload: Record<string, never> }
	| { type: 'viewer:hello'; payload: ViewerHelloPayload }
	| { type: 'viewer:heartbeat-ack'; payload: { timestamp: number } }
	| { type: 'viewer:case-change-ack'; payload: { caseId: string; accession: string } }
	| { type: 'viewer:case-loaded'; payload: { caseId: string; slideCount: number } }
	| { type: 'viewer:error'; payload: { code: string; message: string } }
	| { type: 'viewer:audit-event'; payload: ViewerAuditEvent };

/** All message types (for type guards) */
export type BridgeMessage = OrchestratorMessage | ViewerMessage;

/** Extract the payload type for a given message type */
export type PayloadOf<T extends BridgeMessage['type']> = Extract<BridgeMessage, { type: T }>['payload'];

// ============ Future Extensions (not yet handled) ============

/** Future orchestrator messages for collaboration and search */
// | { type: 'orchestrator:search-results'; payload: { cases: unknown[] } }
// | { type: 'orchestrator:collaboration-join'; payload: { sessionId: string; peers: string[] } }
// | { type: 'orchestrator:annotation-sync'; payload: { annotations: unknown[] } }

/** Future viewer messages for annotations and viewport sync */
// | { type: 'viewer:annotation-saved'; payload: { annotationId: string } }
// | { type: 'viewer:viewport-sync'; payload: { center: { x: number; y: number }; zoom: number; rotation: number } }
// | { type: 'viewer:annotation-deleted'; payload: { annotationId: string } }

/** Configuration for launching the viewer window */
export interface ViewerLaunchConfig extends ModuleLaunchConfig {
	/** JWT access token */
	token: string;
	/** Case identifier */
	caseId: string;
	/** Accession number */
	accession: string;
	/** Tile server URL */
	tileServerUrl: string;
	/** Session service WebSocket URL */
	sessionServiceUrl: string;
	/** User ID */
	userId: string;
	/** URL of the viewer application */
	viewerUrl: string;
	/** Allowed origin of the viewer (for postMessage validation) */
	viewerOrigin: string;
	/** Viewer mode — clinical (default) or educational */
	mode?: ViewerMode;
}
