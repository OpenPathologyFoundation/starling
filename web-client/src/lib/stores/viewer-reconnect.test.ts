import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { page } from '$app/state';
import CasePage from '../../routes/app/case/[accession]/+page.svelte';
import ViewerSwitchWarning from '../components/ViewerSwitchWarning.svelte';
import { activityStore } from './activity.svelte';
import { authStore } from './auth.svelte';
import { ViewerReconnect, viewerReconnect } from './viewer-reconnect.svelte';

const ME = 'identity-me';
const VIEWER = 'pelican-viewer';
const OPEN_KEY = 'starling.viewer-open';

type FakeViewer = { closed: boolean; close: () => void; postMessage: ReturnType<typeof vi.fn> };

function fakeViewer(): FakeViewer {
	return { closed: false, close: vi.fn(), postMessage: vi.fn() };
}

function say(viewer: FakeViewer, payload: Record<string, unknown> = {}, origin = window.location.origin) {
	const event = new Event('message');
	Object.assign(event, {
		origin,
		source: viewer,
		data: {
			type: 'viewer:hello',
			payload: { protocolVersion: '1.0', caseId: 'S26-0003', accession: 'S26-0003', userId: ME, mode: 'clinical', slideCount: 2, ...payload },
		},
	});
	window.dispatchEvent(event);
}

function tell(viewer: FakeViewer, type: string, payload: unknown) {
	const event = new Event('message');
	Object.assign(event, { origin: window.location.origin, source: viewer, data: { type, payload } });
	window.dispatchEvent(event);
}

const sent = (viewer: FakeViewer, type: string) =>
	viewer.postMessage.mock.calls.filter(([message]) => message.type === type).map(([message]) => message.payload);

const viewerActivity = () => activityStore.getActivity(VIEWER);

describe('taking back an open viewer', () => {
	const originalFetch = globalThis.fetch;
	let reconnect: ViewerReconnect;
	let viewer: FakeViewer;

	beforeEach(() => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		sessionStorage.clear();
		viewer = fakeViewer();
		reconnect = new ViewerReconnect();
		globalThis.fetch = vi.fn(() =>
			Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ accessToken: 'fresh-token' }) }),
		) as any;
	});

	afterEach(() => {
		reconnect.stop();
		viewerReconnect.stop();
		activityStore.destroyAll();
		activityStore.activities = {};
		cleanup();
		vi.useRealTimers();
		vi.restoreAllMocks();
		authStore.user = null;
		globalThis.fetch = originalFetch;
	});

	it('reconnects with a fresh token and follows the case of the viewer', async () => {
		reconnect.look(ME);
		say(viewer);
		await vi.waitFor(() => expect(viewerActivity()?.status).toBe('connected'));

		expect(viewerActivity()).toMatchObject({ caseId: 'S26-0003', accession: 'S26-0003', moduleState: { slideCount: 2 } });
		expect(sent(viewer, 'orchestrator:reconnect')).toEqual([
			{ token: 'fresh-token', caseId: 'S26-0003', accession: 'S26-0003', userId: ME, auditEndpoint: '/api/viewer-events' },
		]);
		expect(sent(viewer, 'orchestrator:init')).toEqual([]);
		expect(sent(viewer, 'orchestrator:case-change')).toEqual([]);

		vi.advanceTimersByTime(5000);
		expect(sent(viewer, 'orchestrator:heartbeat').length).toBeGreaterThan(0);
	});

	it('mints one token for several greetings', async () => {
		reconnect.look(ME);
		say(viewer);
		say(viewer);
		await vi.waitFor(() => expect(viewerActivity()?.status).toBe('connected'));
		say(viewer);
		expect(globalThis.fetch).toHaveBeenCalledTimes(1);
		// Still connected here, but the viewer lost touch: it is answered again
		expect(sent(viewer, 'orchestrator:reconnect')).toHaveLength(2);
	});

	it('ends the viewer of another user and gives it no token', async () => {
		reconnect.look(ME);
		say(viewer, { userId: 'identity-other' });
		await vi.advanceTimersByTimeAsync(10);
		expect(viewer.postMessage.mock.calls).toEqual([[{ type: 'orchestrator:logout', payload: {} }, window.location.origin]]);
		expect(globalThis.fetch).not.toHaveBeenCalled();
		expect(viewerActivity()).toBeNull();
	});

	it('ends a viewer that is still open after signing out', () => {
		reconnect.endOpenViewers();
		say(viewer);
		expect(sent(viewer, 'orchestrator:logout')).toHaveLength(1);
		expect(globalThis.fetch).not.toHaveBeenCalled();
	});

	it('ignores another origin and malformed greetings', async () => {
		reconnect.look(ME);
		say(viewer, {}, 'https://elsewhere.example');
		say(viewer, { caseId: 7 });
		say(viewer, { mode: 'other' });
		await vi.advanceTimersByTimeAsync(10);
		expect(viewer.postMessage).not.toHaveBeenCalled();
		expect(globalThis.fetch).not.toHaveBeenCalled();
	});

	it('does not answer a second viewer while one is connected', async () => {
		reconnect.look(ME);
		say(viewer);
		await vi.waitFor(() => expect(viewerActivity()?.status).toBe('connected'));
		const second = fakeViewer();
		say(second, { caseId: 'S26-0008', accession: 'S26-0008' });
		await vi.advanceTimersByTimeAsync(10);
		expect(second.postMessage).not.toHaveBeenCalled();
		expect(viewerActivity()?.caseId).toBe('S26-0003');
	});

	it('gives up when the token is refused or the viewer closes meanwhile', async () => {
		reconnect.look(ME);
		(globalThis.fetch as any).mockResolvedValueOnce({ ok: false, status: 401 });
		vi.spyOn(console, 'error').mockImplementation(() => {});
		say(viewer);
		await vi.advanceTimersByTimeAsync(10);
		say(viewer);
		viewer.closed = true;
		await vi.advanceTimersByTimeAsync(10);
		expect(viewerActivity()).toBeNull();
		expect(viewer.postMessage).not.toHaveBeenCalled();
	});

	it('does not launch over a viewer that reconnects while the launch gets its token', async () => {
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		const answers: ((value: unknown) => void)[] = [];
		(globalThis.fetch as any).mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
		const token = { ok: true, status: 200, json: () => Promise.resolve({ accessToken: 'fresh-token' }) };

		reconnect.look(ME);
		const launch = activityStore.launchActivity(VIEWER, {
			caseId: 'S26-0008', accession: 'S26-0008', tileServerUrl: '/tiles', sessionServiceUrl: '/ws', userId: ME,
		});
		say(viewer);
		answers[1](token);
		await vi.waitFor(() => expect(viewerActivity()?.status).toBe('connected'));
		answers[0](token);
		await launch;
		expect(open).not.toHaveBeenCalled();
		expect(viewerActivity()?.caseId).toBe('S26-0003');
	});

	it('looks for up to three seconds, and only if a viewer was open', async () => {
		reconnect.look(ME);
		expect(reconnect.isLooking).toBe(false);
		await reconnect.settled();

		sessionStorage.setItem(OPEN_KEY, '1');
		const afterReload = new ViewerReconnect();
		expect(afterReload.isLooking).toBe(true);
		afterReload.look(ME);
		vi.advanceTimersByTime(2900);
		expect(afterReload.isLooking).toBe(true);
		vi.advanceTimersByTime(200);
		expect(afterReload.isLooking).toBe(false);
		await afterReload.settled();
		afterReload.stop();
	});

	it('remembers that a viewer was open, without case, user or token', async () => {
		reconnect.look(ME);
		say(viewer);
		await vi.waitFor(() => expect(viewerActivity()?.status).toBe('connected'));
		expect({ ...sessionStorage }).toEqual({ [OPEN_KEY]: '1' });

		activityStore.endViewerSession();
		expect(sent(viewer, 'orchestrator:logout')).toHaveLength(1);
		expect(viewer.close).not.toHaveBeenCalled();
		expect(viewerActivity()?.status).toBe('closed');
		expect(sessionStorage.length).toBe(0);
	});

	it('says on the case page that the viewer shows another case, and asks before switching', async () => {
		authStore.user = { identityId: ME, roles: [], permissions: [] } as any;
		page.params = { accession: 'S26-0008' };
		page.url = new URL('http://localhost/app/case/S26-0008') as any;
		viewerReconnect.look(ME);
		const { getByRole, getByText, findByText } = render(CasePage);
		say(viewer);
		expect(await findByText(/The viewer is showing case/)).toHaveTextContent('S26-0003');

		await fireEvent.click(getByRole('button', { name: 'Switch in Viewer' }));
		await findByText('Switch Viewer Case');
		expect(sent(viewer, 'orchestrator:case-change')).toEqual([]);

		await fireEvent.click(getByText('Switch Case'));
		await waitFor(() =>
			expect(sent(viewer, 'orchestrator:case-change')).toEqual([{ caseId: 'S26-0008', accession: 'S26-0008' }]),
		);
	});

	describe('case switch (SYS-OVI-011, SYS-OVI-026)', () => {
		const NEXT = { caseId: 'S26-0008', accession: 'S26-0008' };

		async function openCasePage(accession: string) {
			authStore.user = { identityId: ME, roles: [], permissions: [] } as any;
			page.params = { accession };
			page.url = new URL(`http://localhost/app/case/${accession}`) as any;
			reconnect.look(ME);
			say(viewer);
			await vi.waitFor(() => expect(viewerActivity()?.status).toBe('connected'));
			render(ViewerSwitchWarning);
			return render(CasePage);
		}

		it('says Viewer Active only once the viewer has confirmed', async () => {
			const { findByRole } = await openCasePage('S26-0008');
			activityStore.sendCaseChange(VIEWER, 'S26-0008', 'S26-0008');
			expect(await findByRole('button', { name: 'Switching viewer...' })).toBeDisabled();
			expect(viewerActivity()?.caseId).toBe('S26-0003');

			tell(viewer, 'viewer:case-change-ack', NEXT);
			await findByRole('button', { name: 'Viewer Active' });
			expect(viewerActivity()?.caseId).toBe('S26-0008');
		});

		it('warns when the viewer stays silent, and lets the user try again', async () => {
			const { findByRole, queryByRole, getByRole } = await openCasePage('S26-0008');
			activityStore.sendCaseChange(VIEWER, 'S26-0008', 'S26-0008');
			await vi.advanceTimersByTimeAsync(10100);
			const warning = await findByRole('alert');
			expect(warning).toHaveTextContent('did not confirm the switch to case S26-0008');
			expect(warning).toHaveTextContent('may still show case S26-0003');
			getByRole('button', { name: 'Switch in Viewer' });

			await fireEvent.click(getByRole('button', { name: 'Try Again' }));
			expect(sent(viewer, 'orchestrator:case-change')).toHaveLength(3);
			tell(viewer, 'viewer:case-change-ack', NEXT);
			await findByRole('button', { name: 'Viewer Active' });
			expect(queryByRole('alert')).toBeNull();
		});

		it('does not call the previous case active either while the switch is unconfirmed', async () => {
			const { findByRole, queryByRole } = await openCasePage('S26-0003');
			await findByRole('button', { name: 'Viewer Active' });
			activityStore.sendCaseChange(VIEWER, 'S26-0008', 'S26-0008');
			await vi.advanceTimersByTimeAsync(10100);
			await findByRole('button', { name: 'Switch in Viewer' });
			expect(queryByRole('button', { name: 'Viewer Active' })).toBeNull();
		});

		it('drops the warning when the viewer is closed', async () => {
			const { queryByRole, findByRole } = await openCasePage('S26-0008');
			activityStore.sendCaseChange(VIEWER, 'S26-0008', 'S26-0008');
			await vi.advanceTimersByTimeAsync(10100);
			viewer.closed = true;
			await vi.advanceTimersByTimeAsync(1100);
			await findByRole('button', { name: 'Launch Viewer' });
			expect(queryByRole('alert')).toBeNull();
		});

		it('follows a case that was changed inside the viewer', async () => {
			const { findByText } = await openCasePage('S26-0003');
			tell(viewer, 'viewer:case-loaded', { caseId: 'S26-0008', slideCount: 3 });
			expect(await findByText(/The viewer is showing case/)).toHaveTextContent('S26-0008');
			expect(viewerActivity()).toMatchObject({ ...NEXT, moduleState: { slideCount: 3 } });
		});
	});
});
