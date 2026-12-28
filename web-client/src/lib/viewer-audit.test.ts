/** Viewer audit events are kept until the server has stored them (SYS-OVI-027) */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signOut } from './sign-out';
import { activityStore } from './stores/activity.svelte';
import { ViewerBridge } from './viewer-bridge';

const ORIGIN = 'http://localhost:5174';
const config = {
	token: 't', caseId: 'A', accession: 'A', viewerUrl: '/viewer/', viewerOrigin: ORIGIN,
	tileServerUrl: '/tiles', sessionServiceUrl: '/ws', userId: 'user-1',
};
const ok = { ok: true, status: 204 };

describe('viewer audit events', () => {
	const originalFetch = globalThis.fetch;
	let bridge: ViewerBridge;
	let viewer: { closed: boolean; close: () => void; postMessage: ReturnType<typeof vi.fn> };
	let post: ReturnType<typeof vi.fn>;

	function say(type: string, payload: unknown) {
		const event = new Event('message');
		Object.assign(event, { origin: ORIGIN, source: viewer, data: { type, payload } });
		window.dispatchEvent(event);
	}
	const record = (eventId?: string) =>
		say('viewer:audit-event', { eventId, eventType: 'VIEWER_SLIDE_VIEWED', caseId: 'A', accessionNumber: 'A', occurredAt: 'now' });
	const bodies = () => post.mock.calls.map(([, init]) => JSON.parse(init.body));
	const posted = () => bodies().map((body) => body.events.map((e: { eventId: string }) => e.eventId));
	const sent = (type: string) => viewer.postMessage.mock.calls.map(([m]) => m).filter((m) => m.type === type).map((m) => m.payload);
	const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

	beforeEach(() => {
		vi.useFakeTimers();
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		post = vi.fn(() => Promise.resolve(ok));
		globalThis.fetch = post as any;
		viewer = { closed: false, close: vi.fn(), postMessage: vi.fn() };
		vi.spyOn(window, 'open').mockReturnValue(viewer as unknown as Window);
		bridge = new ViewerBridge();
		bridge.launch(config);
		say('viewer:ready', {});
	});

	afterEach(() => {
		bridge.destroy();
		activityStore.activities = {};
		vi.useRealTimers();
		vi.restoreAllMocks();
		globalThis.fetch = originalFetch;
	});

	it('tells the viewer that events are confirmed, at launch and after a reconnect', () => {
		expect(sent('orchestrator:init')[0].auditEndpoint).toBe('/api/viewer-events');
		bridge.confirmConnection('A', 'A');
		expect(sent('orchestrator:reconnect')[0].auditEndpoint).toBe('/api/viewer-events');
	});

	it('confirms events only when the server has stored them, and names the user', async () => {
		let answer = (_: unknown) => {};
		post.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
		record('1');
		record('2');
		await pass(5000);
		expect(posted()).toEqual([['1', '2']]);
		expect(bodies()[0].userId).toBe('user-1');
		expect(post.mock.calls[0][1]).toMatchObject({ redirect: 'error', keepalive: true });
		expect(sent('orchestrator:audit-ack')).toEqual([]);
		answer(ok);
		await pass(0);
		expect(sent('orchestrator:audit-ack')).toEqual([{ eventIds: ['1', '2'] }]);
	});

	it.each([
		['is refused', () => Promise.resolve({ ok: false, status: 503 })],
		['cannot be sent', () => Promise.reject(new Error('offline'))],
	])('tries again without waiting for another event when a batch %s', async (_, failure) => {
		post.mockImplementationOnce(failure).mockImplementationOnce(failure);
		record('1');
		await pass(5000);
		expect(sent('orchestrator:audit-ack')).toEqual([]);
		await pass(5000 + 10000);
		expect(posted()).toEqual([['1'], ['1'], ['1']]);
		expect(sent('orchestrator:audit-ack')).toEqual([{ eventIds: ['1'] }]);
		await pass(120000);
		expect(post).toHaveBeenCalledTimes(3);
	});

	it('waits at most a minute between attempts', async () => {
		post.mockResolvedValue({ ok: false, status: 503 });
		record('1');
		await pass(300000);
		const before = post.mock.calls.length;
		await pass(120000);
		expect(post.mock.calls.length - before).toBe(2);
	});

	it('takes an event that the viewer sends again only once', async () => {
		record('1');
		record('1');
		await pass(5000);
		expect(posted()).toEqual([['1']]);
	});

	it('gives events of an older viewer an ID, the same in every attempt', async () => {
		post.mockResolvedValueOnce({ ok: false, status: 503 });
		record();
		await pass(10000);
		expect(posted()[0][0]).toMatch(/^[0-9a-f-]{36}$/);
		expect(posted()[1]).toEqual(posted()[0]);
	});

	it('sends many events in several requests', async () => {
		for (let i = 0; i < 150; i++) record(String(i));
		await pass(5000);
		expect(posted().map((ids) => ids.length)).toEqual([100, 50]);
	});

	it('still delivers after the viewer was closed', async () => {
		post.mockResolvedValueOnce({ ok: false, status: 503 });
		record('1');
		viewer.closed = true;
		await pass(10000);
		expect(posted()).toEqual([['1'], ['1']]);
	});

	describe('sign-out', () => {
		const order: string[] = [];
		beforeEach(() => {
			order.length = 0;
			activityStore.register('pelican-viewer', { activityId: 'pelican-viewer', bridge } as any);
		});

		it('waits for the last events', async () => {
			post.mockImplementation(() => new Promise((resolve) => setTimeout(() => (order.push('stored'), resolve(ok)), 300)));
			record('1');
			void signOut((url) => order.push(url));
			await pass(400);
			expect(order).toEqual(['stored', '/auth/logout']);
			expect(sent('orchestrator:logout')).toHaveLength(1);
		});

		it('does not wait for a server that does not answer', async () => {
			post.mockImplementation(() => new Promise(() => {}));
			record('1');
			void signOut((url) => order.push(url));
			await pass(1900);
			expect(order).toEqual([]);
			await pass(200);
			expect(order).toEqual(['/auth/logout']);
		});

		it('works without a viewer', async () => {
			activityStore.activities = {};
			void signOut((url) => order.push(url));
			await pass(0);
			expect(order).toEqual(['/auth/logout']);
		});
	});
});
