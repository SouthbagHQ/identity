<script lang="ts">
	import type { ActionData, PageData } from './$types';
	let { data, form }: { data: PageData; form: ActionData } = $props();
</script>
<svelte:head><title>Southbag PIN | Southbag Identity™</title></svelte:head>
<main>
	<p>Southbag Identity™ / Southbag PIN</p>
	<h1>{data.setup ? 'Set your Southbag PIN' : 'Enter your Southbag PIN'}</h1>
	<p>{data.setup ? 'Choose one digit, from 0 to 9. You will use it after signing in and in Online Banking.' : 'One digit is required to continue.'}</p>
	<form method="post">
		<label>Southbag PIN <input type="password" name="pin" inputmode="numeric" pattern="[0-9]" maxlength="1" autocomplete="off" required /></label>
		{#if data.setup}<label>Confirm PIN <input type="password" name="confirm" inputmode="numeric" pattern="[0-9]" maxlength="1" autocomplete="off" required /></label>{/if}
		{#if form?.message}<p role="alert">{form.message}</p>{/if}
		<button>Continue</button>
	</form>
	<a href="/login">Back to sign-in</a>
</main>
<style>
	main { max-width: 32rem; margin: 8vh auto; padding: 24px; }
	form, label { display: grid; gap: 10px; margin-block: 16px; }
	input { max-width: 8rem; }
	button { justify-self: start; }
</style>
