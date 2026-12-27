<!-- Renders a worklist page inside the real worklist layout, as SvelteKit does. -->
<script lang="ts">
	import Layout from '../routes/app/worklist/+layout.svelte';
	import AllCases from '../routes/app/worklist/+page.svelte';
	import MyCases from '../routes/app/worklist/my-cases/+page.svelte';

	let { route }: { route: 'all' | 'mine' } = $props();
</script>

<Layout>
	{#if route === 'mine'}
		<MyCases />
	{:else}
		<AllCases />
	{/if}
</Layout>
