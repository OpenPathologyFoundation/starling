<script lang="ts">
	/** Shown on every page: the viewer did not confirm a case switch (SYS-OVI-011) */
	import { activityStore } from '$lib/stores/activity.svelte';

	const viewer = $derived(activityStore.getActivity('pelican-viewer'));
	const pending = $derived(viewer?.moduleState.caseSwitch);

	function tryAgain(): void {
		if (pending) activityStore.sendCaseChange('pelican-viewer', pending.caseId, pending.accession);
	}
</script>

{#if viewer && pending?.overdue}
	<div
		role="alert"
		class="flex shrink-0 items-center justify-between gap-4 border-b border-red-500/40 bg-red-500/10 px-6 py-3 text-sm text-clinical-text"
	>
		<p>
			<span class="font-semibold">The viewer did not confirm the switch to case <span class="font-mono">{pending.accession}</span>.</span>
			It may still show case <span class="font-mono font-semibold">{viewer.accession}</span>. Check the case number in the
			viewer, or close the viewer and open it again.
		</p>
		<button
			type="button"
			class="shrink-0 rounded-md border border-clinical-border bg-clinical-surface px-3 py-1.5 font-medium hover:bg-clinical-hover"
			onclick={tryAgain}
		>
			Try Again
		</button>
	</div>
{/if}
