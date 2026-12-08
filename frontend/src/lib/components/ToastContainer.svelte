<script lang="ts">
	import { CircleAlert, CircleCheck, Info, X } from '@lucide/svelte';
	import { toastStore } from '$lib/stores/toastStore.svelte';

	const ICONS = {
		success: CircleCheck,
		error: CircleAlert,
		info: Info
	} as const;

	const STYLES = {
		success: 'border-emerald-400/40 bg-emerald-400/10 text-emerald-200',
		error: 'border-rose-400/40 bg-rose-400/10 text-rose-200',
		info: 'border-cyan-400/40 bg-cyan-400/10 text-cyan-200'
	} as const;
</script>

<div class="pointer-events-none fixed bottom-4 right-4 z-[200] flex w-80 flex-col gap-2">
	{#each toastStore.items as toast (toast.id)}
		{@const Icon = ICONS[toast.kind]}
		<div
			class={`pointer-events-auto flex items-start gap-2 rounded-lg border px-3 py-2 text-xs shadow-lg backdrop-blur ${STYLES[toast.kind]}`}
			role="status"
		>
			<Icon size={14} class="mt-0.5 shrink-0" />
			<span class="flex-1 leading-snug">{toast.message}</span>
			<button
				type="button"
				class="shrink-0 text-current opacity-60 hover:opacity-100"
				onclick={() => toastStore.dismiss(toast.id)}
				aria-label="閉じる"
			>
				<X size={12} />
			</button>
		</div>
	{/each}
</div>
