import { activityStore } from '$lib/stores/activity.svelte';

/** Signing out does not wait longer than this for the last audit events */
const MAX_WAIT_MS = 2000;

/** End the viewer, let its last audit events reach the server while the session is valid, then sign out. */
export async function signOut(go: (url: string) => void = (url) => window.location.assign(url)): Promise<void> {
	await Promise.race([
		activityStore.endViewerSession(),
		new Promise((resolve) => setTimeout(resolve, MAX_WAIT_MS)),
	]);
	go('/auth/logout');
}
