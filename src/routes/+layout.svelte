<script lang="ts">
	import './layout.css';

	let { data, children } = $props();

	// palantir.js settles the identity on page load; this only follows changes that happen
	// during client-side navigation without a reload (e.g. a session expiring mid-visit).
	let knownUserId: string | null | undefined = undefined;
	$effect(() => {
		const id = data.user?.id ?? null;
		if (knownUserId === undefined) {
			knownUserId = id;
			return;
		}
		if (id === knownUserId) return;
		knownUserId = id;
		if (data.user) window.palantir?.identify(data.user);
		else window.palantir?.reset();
	});
</script>

<svelte:head>
	<link rel="icon" href="/logo.png" type="image/png" />
	{#if !data.noAnalytics}
	<script
		src="https://cdn.jsdelivr.net/gh/southbag-agent/southbag.js@ffb01b96602e488702acd5897ddc384f0d65cbec/southbag.js" integrity="sha384-dUuMJLfNDWaxW0dKYOA/XcF6mMyMa5kzHCkzNSkMQpeRpqjfn6/l+AFUi5Nd6Y9v" crossorigin="anonymous"
		data-app="identity"
		data-user-id={data.user?.id}
		data-user-email={data.user?.email}
		data-user-name={data.user?.name}
	></script>
	{/if}
</svelte:head>
<div class="southbag-shell">
	{@render children()}
</div>
