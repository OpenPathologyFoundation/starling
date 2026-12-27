import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import * as navigation from '$app/navigation';
import { page } from '$app/state';
import { authStore } from '$lib/stores/auth.svelte';
import { worklistStore } from '$lib/stores/worklist.svelte';
import WorklistRoute from '../../../test-mocks/WorklistRoute.svelte';

const ME = 'identity-me';

function item(accessionNumber: string, assignedToIdentityId: string) {
	return {
		id: accessionNumber,
		accessionNumber,
		patientDisplay: 'Test Patient',
		patientMrn: 'XN-1',
		service: 'SURGICAL',
		status: 'PENDING_SIGNOUT',
		priority: 'ROUTINE',
		caseDate: '2026-01-01',
		assignedToIdentityId,
	};
}

const ALL = [item('S26-0001', 'identity-other'), item('S26-0002', ME), item('S26-0003', 'identity-other')];

/** Answers like the server: only the user's cases when `myCasesOnly` is set. */
function answer(url: string) {
	const mine = new URL(url, 'http://localhost').searchParams.get('myCasesOnly') === 'true';
	const items = mine ? ALL.filter((i) => i.assignedToIdentityId === ME) : ALL;
	return {
		ok: true,
		status: 200,
		json: () => Promise.resolve({ items, page: 0, totalItems: items.length, totalPages: 1, counts: null }),
	};
}

const shown = (container: HTMLElement) =>
	[...container.querySelectorAll('tbody tr a')].map((a) => a.textContent?.trim()).sort();

const ALL_IDS = ['S26-0001', 'S26-0002', 'S26-0003'];

describe('worklist pages', () => {
	const originalFetch = globalThis.fetch;

	beforeEach(() => {
		localStorage.clear();
		worklistStore.clear();
		worklistStore.clearFilters();
		worklistStore.filters.myCasesOnly = false;
		authStore.user = { identityId: ME, roles: ['ADMIN'], permissions: ['CASE_REASSIGN'] } as any;
		globalThis.fetch = vi.fn((url: string) => Promise.resolve(answer(url))) as any;
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		authStore.user = null;
		globalThis.fetch = originalFetch;
	});

	it('shows only my cases when My Cases is opened directly', async () => {
		page.url = new URL('http://localhost/app/worklist/my-cases') as any;
		const { container } = render(WorklistRoute, { route: 'mine' });
		await waitFor(() => expect(worklistStore.lastRefreshTime && !worklistStore.isLoading).toBeTruthy());
		await waitFor(() => expect(shown(container)).toEqual(['S26-0002']));
	});

	it('shows the right cases when moving between the two pages', async () => {
		page.url = new URL('http://localhost/app/worklist/my-cases') as any;
		const { container, rerender } = render(WorklistRoute, { route: 'mine' });
		await waitFor(() => expect(shown(container)).toEqual(['S26-0002']));
		await rerender({ route: 'all' });
		await waitFor(() => expect(shown(container)).toEqual(ALL_IDS));
		await rerender({ route: 'mine' });
		await waitFor(() => expect(shown(container)).toEqual(['S26-0002']));
	});

	it('ignores an older answer that arrives after a newer one', async () => {
		const pending: Array<() => void> = [];
		globalThis.fetch = vi.fn(
			(url: string) => new Promise((resolve) => pending.push(() => resolve(answer(url)))),
		) as any;
		worklistStore.filters.myCasesOnly = true;
		const older = worklistStore.loadWorklist();
		worklistStore.filters.myCasesOnly = false;
		const newer = worklistStore.loadWorklist();
		pending[1]();
		await newer;
		pending[0]();
		await older;
		expect(worklistStore.items).toHaveLength(3);
		expect(worklistStore.isLoading).toBe(false);
	});

	describe('opening a case', () => {
		const router = vi.fn((e: Event) => e.preventDefault());

		afterEach(() => {
			document.documentElement.removeEventListener('click', router);
			router.mockClear();
		});

		/** `router` stands in for SvelteKit's, which listens for link clicks on the document element. */
		async function setup() {
			page.url = new URL('http://localhost/app/worklist') as any;
			const goto = vi.spyOn(navigation, 'goto');
			const { container } = render(WorklistRoute, { route: 'all' });
			await waitFor(() => expect(shown(container)).toEqual(ALL_IDS));
			document.documentElement.addEventListener('click', router);
			return { container, goto };
		}

		it('leaves a click on the case number to the router, so the page is not reloaded', async () => {
			const { container, goto } = await setup();
			await fireEvent.click(container.querySelector('a[href="/app/case/S26-0001"]')!);
			expect(router).toHaveBeenCalledTimes(1);
			expect(goto).not.toHaveBeenCalled();
		});

		it('opens the case when the rest of the row is clicked', async () => {
			const { container, goto } = await setup();
			const row = container.querySelector('a[href="/app/case/S26-0001"]')!.closest('tr')!;
			await fireEvent.click(row.querySelectorAll('td')[3]);
			expect(goto).toHaveBeenCalledTimes(1);
			expect(goto).toHaveBeenCalledWith('/app/case/S26-0001');
		});
	});
});
