/** The viewer offers the focus map only where the installation asks for it (SYS-FMP-004) */
import { afterEach, expect, it, vi } from 'vitest';
import { env as publicEnv } from '$env/dynamic/public';
import { ViewerBridge } from './viewer-bridge';

// SvelteKit types a variable that is in .env as always present
const env: Record<string, string | undefined> = publicEnv;
const ORIGIN = 'http://localhost:5174';
let bridge: ViewerBridge;

afterEach(() => {
	bridge.destroy();
	delete env.PUBLIC_FOCUS_MAP;
	vi.restoreAllMocks();
});

it.each([
	[undefined, false],
	['', false],
	['false', false],
	['true', true],
])('PUBLIC_FOCUS_MAP=%s', (setting, offered) => {
	env.PUBLIC_FOCUS_MAP = setting;
	const viewer = { closed: false, close: vi.fn(), postMessage: vi.fn() };
	vi.spyOn(window, 'open').mockReturnValue(viewer as unknown as Window);
	bridge = new ViewerBridge();
	bridge.launch({
		token: 't', caseId: 'A', accession: 'A', viewerUrl: '/viewer/', viewerOrigin: ORIGIN,
		tileServerUrl: '/tiles', sessionServiceUrl: '/ws', userId: 'user-1',
	});
	const ready = new Event('message');
	Object.assign(ready, { origin: ORIGIN, source: viewer, data: { type: 'viewer:ready', payload: {} } });
	window.dispatchEvent(ready);

	const init = viewer.postMessage.mock.calls.map(([m]) => m).find((m) => m.type === 'orchestrator:init');
	expect(init.payload.focusMap).toBe(offered);
});
