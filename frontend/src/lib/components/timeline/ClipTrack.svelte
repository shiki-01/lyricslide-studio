<script lang="ts">
	import {
		OctagonX,
		Sparkles,
		TextAlignCenter,
		TextAlignEnd,
		TextAlignStart,
		TriangleExclamationPoint,
		User
	} from '@lucide/svelte';
	import { formatMsToTimestamp } from '$lib/formats/timestamp';
	import { validateLines, type ValidationIssue } from '$lib/formats/validator';
	import {
		clampMoveOrResize,
		cloneLines,
		shiftLines
	} from '$lib/stores/lineOperations';
	import type { SelectionMode } from '$lib/stores/projectStore.svelte';
	import { normalizeWheelDelta } from '$lib/timeline/canvasUtils';
	import {
		computeClipGeometry,
		findClipsInMarquee,
		getClipVisualWidthPx,
		isClipVisible,
		type ClipGeometry
	} from '$lib/timeline/clipLayout';
	import { findSnapPoint, type SnapTarget } from '$lib/timeline/snap';
	import { msToPx, pxToMs, type TimeScaleParams } from '$lib/timeline/timeScale';
	import {
		WORDS_LINK_TOLERANCE_MS,
		adjustWordEnd,
		adjustWordStart,
		moveWordSegment
	} from '$lib/timeline/wordTimingOps';
	import type { VadSegment } from '$lib/types/api';
	import type { BpmGridSettings, StudioLyricsLine } from '$lib/types/lyrics';

	export interface ClipTrackProps {
		/** Single source of truth timeline coordinate scale. */
		scale: TimeScaleParams;
		/** Chronological list of studio lyrics lines. */
		lines: readonly StudioLyricsLine[];
		/** Currently selected line IDs. */
		selectedLineIds: ReadonlySet<string>;
		/** Currently active/focused line ID. */
		activeLineId?: string | null;
		/** Total audio/timeline duration in ms. */
		durationMs?: number;
		/** Current playhead position in ms. */
		currentMs: number;
		/** VAD singing segments used as magnetic snap anchors. */
		vadSegments?: readonly VadSegment[];
		/** Optional BPM grid settings used as magnetic snap anchors. */
		bpmGrid?: BpmGridSettings;
		/** Master magnetic snap toggle. */
		snapEnabled?: boolean;
		/** Pre-computed validation issues (computed internally if omitted). */
		validationIssues?: readonly ValidationIssue[];
		/** Track height in CSS pixels (default 104). */
		height?: number;
		/** Selection callbacks. */
		onSelectLine?: (lineId: string, mode: SelectionMode) => void;
		onSelectLines?: (lineIds: Set<string>) => void;
		onClearSelection?: () => void;
		/** Transaction & live-preview callbacks for drag/resize operations. */
		onBeginTransaction?: () => void;
		onPreviewLines?: (nextLines: StudioLyricsLine[]) => void;
		onCommitTransaction?: (label: string) => void;
		onCancelTransaction?: () => void;
		/** Inline editing & double-click add callbacks. */
		onUpdateLineText?: (lineId: string, text: string) => void;
		onAddLineAt?: (timestampMs: number) => string | null | void;
		/** Wheel scroll & zoom callbacks (forwarded to parent timeline). */
		onWheelScroll?: (deltaMs: number) => void;
		onWheelZoom?: (factor: number, anchorPx: number) => void;
		/** Optional extra CSS classes. */
		class?: string;
	}

	let {
		scale,
		lines,
		selectedLineIds,
		activeLineId = null,
		durationMs = 0,
		currentMs,
		vadSegments = [],
		bpmGrid,
		snapEnabled = true,
		validationIssues,
		height = 104,
		onSelectLine,
		onSelectLines,
		onClearSelection,
		onBeginTransaction,
		onPreviewLines,
		onCommitTransaction,
		onCancelTransaction,
		onUpdateLineText,
		onAddLineAt,
		onWheelScroll,
		onWheelZoom,
		class: className = ''
	}: ClipTrackProps = $props();

	const SNAP_THRESHOLD_PX = 8;
	const DRAG_THRESHOLD_PX = 3;

	let containerEl: HTMLDivElement | undefined = $state();
	let containerWidth = $state(0);

	// Inline editing state
	let editingLineId = $state<string | null>(null);
	let editingText = $state('');
	let editInputEl: HTMLInputElement | undefined = $state();

	// Snap indicator shown while dragging/resizing
	let activeSnap = $state<SnapTarget | null>(null);

	// Marquee selection rectangle (in local track CSS pixels)
	interface MarqueeRect {
		startX: number;
		startY: number;
		currentX: number;
		currentY: number;
	}
	let marquee = $state<MarqueeRect | null>(null);

	// Active pointer interaction state
	type InteractionKind =
		| 'move'
		| 'resize-left'
		| 'resize-right'
		| 'marquee'
		| 'word-start'
		| 'word-end'
		| 'word-move';
	interface DragState {
		kind: InteractionKind;
		pointerId: number;
		startClientX: number;
		startClientY: number;
		startLocalX: number;
		startLocalY: number;
		started: boolean;
		lineId?: string;
		initialLines: StudioLyricsLine[];
		dragSelectedIds: Set<string>;
		anchorOrigStartMs: number;
		anchorOrigEndMs: number | undefined;
		anchorEffectiveEndMs: number;
		wasAlreadySelected: boolean;
		hadModifier: boolean;
		nextLineStartMs: number | null;
		/** Word index within `lineId`'s `formatProps.words`; set only for `word-*` interaction kinds. */
		wordIndex?: number;
	}
	let dragState: DragState | null = null;
	let isDragging = $state(false);

	// Hovered word tick (for highlight + tooltip, independent of dragging)
	let hoveredWord = $state<{ lineId: string; wordIndex: number } | null>(null);

	let drawScale = $derived<TimeScaleParams>({
		scrollLeftMs: scale.scrollLeftMs,
		msPerPx: scale.msPerPx,
		viewportWidthPx: containerWidth > 0 ? containerWidth : scale.viewportWidthPx
	});

	let computedIssues = $derived<readonly ValidationIssue[]>(
		validationIssues ?? validateLines(lines as StudioLyricsLine[])
	);

	let errorLineIds = $derived.by(() => {
		const set = new Set<string>();
		for (const issue of computedIssues) {
			if (issue.severity === 'error' && issue.lineId) {
				set.add(issue.lineId);
			}
		}
		return set;
	});

	let warningLineIds = $derived.by(() => {
		const set = new Set<string>();
		for (const issue of computedIssues) {
			if (issue.severity === 'warning' && issue.lineId) {
				set.add(issue.lineId);
			}
		}
		return set;
	});

	interface VisibleClipItem {
		line: StudioLyricsLine;
		index: number;
		geom: ClipGeometry;
		visualWidthPx: number;
		isSelected: boolean;
		isActive: boolean;
		isLowConfidence: boolean;
		hasError: boolean;
		hasWarning: boolean;
		showWordTicks: boolean;
	}

	let singleSelectedId = $derived<string | null>(
		selectedLineIds.size === 1 ? (selectedLineIds.values().next().value ?? null) : null
	);

	let visibleClips = $derived.by<VisibleClipItem[]>(() => {
		const vpWidth = drawScale.viewportWidthPx;
		if (vpWidth <= 0) return [];
		const items: VisibleClipItem[] = [];
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			const nextLine = i + 1 < lines.length ? lines[i + 1] : null;
			const geom = computeClipGeometry(line, nextLine, durationMs, drawScale);
			if (!isClipVisible(geom, vpWidth, 64)) continue;

			const isSelected = selectedLineIds.has(line.id);
			const hasWords = (line.formatProps?.words?.length ?? 0) > 0;

			items.push({
				line,
				index: i,
				geom,
				visualWidthPx: getClipVisualWidthPx(geom),
				isSelected,
				isActive: activeLineId === line.id,
				isLowConfidence: line.confidence !== undefined && line.confidence < 0.5,
				hasError: errorLineIds.has(line.id),
				hasWarning: warningLineIds.has(line.id),
				showWordTicks: hasWords && singleSelectedId === line.id
			});
		}
		return items;
	});

	let snapGuidePx = $derived<number | null>(
		activeSnap ? msToPx(activeSnap.ms, drawScale) : null
	);

	// Identifies the word-tick handle/segment currently being dragged, re-derived whenever
	// `isDragging` flips (dragState itself is a plain, non-reactive variable).
	let activeWordDrag = $derived.by<{
		lineId: string;
		wordIndex: number;
		kind: 'word-start' | 'word-end' | 'word-move';
	} | null>(() => {
		if (!isDragging || !dragState || !dragState.lineId || dragState.wordIndex === undefined) {
			return null;
		}
		if (
			dragState.kind !== 'word-start' &&
			dragState.kind !== 'word-end' &&
			dragState.kind !== 'word-move'
		) {
			return null;
		}
		return { lineId: dragState.lineId, wordIndex: dragState.wordIndex, kind: dragState.kind };
	});

	// Floating feedback pill content for the word tick currently being dragged.
	let dragFeedback = $derived.by<{ text: string; label: string; ms: number } | null>(() => {
		const info = activeWordDrag;
		if (!info) return null;
		const activeLine = lines.find((l) => l.id === info.lineId);
		const w = activeLine?.formatProps?.words?.[info.wordIndex];
		if (!activeLine || !w) return null;

		if (info.kind === 'word-end') {
			const endMs = w.endMs ?? w.startMs;
			return { text: w.text, label: formatMsToTimestamp(endMs), ms: endMs };
		}
		if (info.kind === 'word-move') {
			const label =
				w.endMs !== undefined
					? `${formatMsToTimestamp(w.startMs)} – ${formatMsToTimestamp(w.endMs)}`
					: formatMsToTimestamp(w.startMs);
			return { text: w.text, label, ms: w.startMs };
		}
		return { text: w.text, label: formatMsToTimestamp(w.startMs), ms: w.startMs };
	});

	// Track container width via ResizeObserver
	$effect(() => {
		if (!containerEl) return;
		containerWidth = containerEl.clientWidth;

		const observer = new ResizeObserver((entries) => {
			for (const entry of entries) {
				const w = Math.round(entry.contentRect.width);
				if (w !== containerWidth) {
					containerWidth = w;
				}
			}
		});
		observer.observe(containerEl);

		return () => {
			observer.disconnect();
		};
	});

	// Non-passive wheel listener for scroll & cursor-anchored zoom
	$effect(() => {
		const el = containerEl;
		if (!el) return;

		const handleWheel = (e: WheelEvent): void => {
			if (e.ctrlKey || e.metaKey) {
				if (!onWheelZoom) return;
				e.preventDefault();
				const rect = el.getBoundingClientRect();
				const anchorPx = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
				const normalizedY = normalizeWheelDelta(e.deltaY, e.deltaMode);
				if (normalizedY === 0) return;
				const factor = Math.max(0.5, Math.min(2.0, Math.exp(normalizedY * 0.0025)));
				onWheelZoom(factor, anchorPx);
				return;
			}

			if (!onWheelScroll) return;
			const rawDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
			if (rawDelta === 0) return;
			e.preventDefault();
			const deltaPx = normalizeWheelDelta(rawDelta, e.deltaMode);
			onWheelScroll(deltaPx * scale.msPerPx);
		};

		el.addEventListener('wheel', handleWheel, { passive: false });
		return () => {
			el.removeEventListener('wheel', handleWheel);
		};
	});

	// Auto-focus inline editor input when opened
	$effect(() => {
		if (editingLineId && editInputEl) {
			editInputEl.focus();
			editInputEl.select();
		}
	});

	function getLocalCoords(clientX: number, clientY: number): { x: number; y: number } {
		if (!containerEl) return { x: 0, y: 0 };
		const rect = containerEl.getBoundingClientRect();
		return {
			x: clientX - rect.left,
			y: clientY - rect.top
		};
	}

	function snapTimestamp(
		rawMs: number,
		excludeIds: ReadonlySet<string>,
		sourceLines: readonly StudioLyricsLine[],
		altPressed: boolean
	): { ms: number; target: SnapTarget | null } {
		const res = findSnapPoint(rawMs, {
			thresholdPx: SNAP_THRESHOLD_PX,
			msPerPx: drawScale.msPerPx,
			playheadMs: currentMs,
			lines: sourceLines,
			excludeLineIds: excludeIds,
			vadSegments,
			bpmGrid,
			snapEnabled,
			altPressed
		});
		return {
			ms: res.ms,
			target: res.snapped && res.target ? res.target : null
		};
	}

	function startInlineEdit(line: StudioLyricsLine): void {
		editingLineId = line.id;
		editingText = line.text;
	}

	function commitInlineEdit(): void {
		if (!editingLineId) return;
		const id = editingLineId;
		const nextText = editingText;
		const original = lines.find((l) => l.id === id);
		editingLineId = null;
		if (original && original.text !== nextText) {
			onUpdateLineText?.(id, nextText);
		}
	}

	function cancelInlineEdit(): void {
		editingLineId = null;
	}

	function handleClipPointerDown(
		e: PointerEvent,
		item: VisibleClipItem,
		kind: 'move' | 'resize-left' | 'resize-right'
	): void {
		if (e.button !== 0 || editingLineId === item.line.id) return;
		e.stopPropagation();

		// Commit any open inline edit before starting a new drag
		if (editingLineId) {
			commitInlineEdit();
		}

		const { x, y } = getLocalCoords(e.clientX, e.clientY);
		const hadModifier = e.shiftKey || e.ctrlKey || e.metaKey;
		const wasAlreadySelected = selectedLineIds.has(item.line.id);

		// Selection handling on pointerdown
		let dragSelectedIds: Set<string>;
		if (kind !== 'move') {
			if (!wasAlreadySelected) {
				onSelectLine?.(item.line.id, 'replace');
			}
			dragSelectedIds = new Set([item.line.id]);
		} else if (e.shiftKey) {
			onSelectLine?.(item.line.id, 'range');
			dragSelectedIds = new Set(selectedLineIds);
			dragSelectedIds.add(item.line.id);
		} else if (e.ctrlKey || e.metaKey) {
			onSelectLine?.(item.line.id, 'toggle');
			dragSelectedIds = new Set(selectedLineIds);
			if (wasAlreadySelected) {
				dragSelectedIds.delete(item.line.id);
			} else {
				dragSelectedIds.add(item.line.id);
			}
		} else if (wasAlreadySelected && selectedLineIds.size > 1) {
			// Keep multi-selection intact so user can drag all selected clips together
			dragSelectedIds = new Set(selectedLineIds);
		} else {
			onSelectLine?.(item.line.id, 'replace');
			dragSelectedIds = new Set([item.line.id]);
		}

		const nextLine = item.index + 1 < lines.length ? lines[item.index + 1] : null;

		dragState = {
			kind,
			pointerId: e.pointerId,
			startClientX: e.clientX,
			startClientY: e.clientY,
			startLocalX: x,
			startLocalY: y,
			started: false,
			lineId: item.line.id,
			initialLines: cloneLines(lines),
			dragSelectedIds,
			anchorOrigStartMs: item.line.timestamp,
			anchorOrigEndMs: item.line.endTimestamp,
			anchorEffectiveEndMs: item.geom.effectiveEndMs,
			wasAlreadySelected,
			hadModifier,
			nextLineStartMs: nextLine ? nextLine.timestamp : null
		};

		containerEl?.setPointerCapture(e.pointerId);
	}

	function handleWordPointerDown(
		e: PointerEvent,
		item: VisibleClipItem,
		wordIndex: number,
		kind: 'word-start' | 'word-end' | 'word-move'
	): void {
		if (e.button !== 0) return;
		e.stopPropagation();

		const words = item.line.formatProps?.words;
		if (!words || wordIndex < 0 || wordIndex >= words.length) return;
		const w = words[wordIndex];

		const { x, y } = getLocalCoords(e.clientX, e.clientY);

		dragState = {
			kind,
			pointerId: e.pointerId,
			startClientX: e.clientX,
			startClientY: e.clientY,
			startLocalX: x,
			startLocalY: y,
			started: false,
			lineId: item.line.id,
			initialLines: cloneLines(lines),
			dragSelectedIds: new Set([item.line.id]),
			anchorOrigStartMs: w.startMs,
			anchorOrigEndMs: w.endMs,
			anchorEffectiveEndMs: item.geom.effectiveEndMs,
			wasAlreadySelected: true,
			hadModifier: false,
			nextLineStartMs: null,
			wordIndex
		};

		containerEl?.setPointerCapture(e.pointerId);
	}

	function handleTrackPointerDown(e: PointerEvent): void {
		if (e.button !== 0 || !containerEl) return;
		if (editingLineId) {
			commitInlineEdit();
		}

		const { x, y } = getLocalCoords(e.clientX, e.clientY);
		dragState = {
			kind: 'marquee',
			pointerId: e.pointerId,
			startClientX: e.clientX,
			startClientY: e.clientY,
			startLocalX: x,
			startLocalY: y,
			started: false,
			initialLines: [],
			dragSelectedIds: new Set(),
			anchorOrigStartMs: 0,
			anchorOrigEndMs: undefined,
			anchorEffectiveEndMs: 0,
			wasAlreadySelected: false,
			hadModifier: e.shiftKey || e.ctrlKey || e.metaKey,
			nextLineStartMs: null
		};

		containerEl.setPointerCapture(e.pointerId);
	}

	function handleTrackPointerMove(e: PointerEvent): void {
		if (!dragState || e.pointerId !== dragState.pointerId) return;

		const dx = e.clientX - dragState.startClientX;
		const dy = e.clientY - dragState.startClientY;

		if (!dragState.started) {
			if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
			dragState.started = true;
			isDragging = true;

			if (dragState.kind !== 'marquee') {
				onBeginTransaction?.();
			}
		}

		if (dragState.kind === 'marquee') {
			const { x, y } = getLocalCoords(e.clientX, e.clientY);
			const clampedX = Math.max(0, Math.min(containerWidth, x));
			const clampedY = Math.max(0, Math.min(height, y));
			marquee = {
				startX: dragState.startLocalX,
				startY: dragState.startLocalY,
				currentX: clampedX,
				currentY: clampedY
			};

			const rectStartMs = pxToMs(Math.min(dragState.startLocalX, clampedX), drawScale);
			const rectEndMs = pxToMs(Math.max(dragState.startLocalX, clampedX), drawScale);
			const matched = findClipsInMarquee(lines, rectStartMs, rectEndMs, durationMs);
			onSelectLines?.(matched);
			return;
		}

		const rawDeltaMs = dx * drawScale.msPerPx;
		const altPressed = e.altKey;

		if (dragState.kind === 'move' && dragState.lineId) {
			if (dragState.dragSelectedIds.size > 1) {
				// Multi-line move: snap anchor line's start
				const rawAnchorStart = Math.max(0, dragState.anchorOrigStartMs + rawDeltaMs);
				const snapped = snapTimestamp(
					rawAnchorStart,
					dragState.dragSelectedIds,
					dragState.initialLines,
					altPressed
				);
				activeSnap = snapped.target;
				const appliedDelta = Math.round(snapped.ms - dragState.anchorOrigStartMs);
				const preview = shiftLines(
					dragState.initialLines,
					dragState.dragSelectedIds,
					appliedDelta
				);
				onPreviewLines?.(preview);
			} else {
				// Single-line move: try snapping start edge (and end edge for closed clips)
				const exclude = new Set([dragState.lineId]);
				const rawStart = Math.max(0, dragState.anchorOrigStartMs + rawDeltaMs);
				const startSnap = snapTimestamp(rawStart, exclude, dragState.initialLines, altPressed);

				let targetStart = startSnap.ms;
				let chosenSnap = startSnap.target;

				if (!chosenSnap && dragState.anchorOrigEndMs !== undefined) {
					const dur = dragState.anchorOrigEndMs - dragState.anchorOrigStartMs;
					const rawEnd = rawStart + dur;
					const endSnap = snapTimestamp(rawEnd, exclude, dragState.initialLines, altPressed);
					if (endSnap.target) {
						targetStart = Math.max(0, endSnap.ms - dur);
						chosenSnap = endSnap.target;
					}
				}

				activeSnap = chosenSnap;
				const preview = clampMoveOrResize(
					dragState.initialLines,
					dragState.lineId,
					targetStart,
					undefined,
					{ durationMs: durationMs > 0 ? durationMs : undefined, preventOverlap: true }
				);
				onPreviewLines?.(preview);
			}
			return;
		}

		if (dragState.kind === 'resize-left' && dragState.lineId) {
			const exclude = new Set([dragState.lineId]);
			const rawStart = Math.max(0, dragState.anchorOrigStartMs + rawDeltaMs);
			const snapped = snapTimestamp(rawStart, exclude, dragState.initialLines, altPressed);
			activeSnap = snapped.target;

			const nextEndArg =
				dragState.anchorOrigEndMs !== undefined ? dragState.anchorOrigEndMs : null;
			const preview = clampMoveOrResize(
				dragState.initialLines,
				dragState.lineId,
				snapped.ms,
				nextEndArg,
				{ durationMs: durationMs > 0 ? durationMs : undefined, preventOverlap: true }
			);
			onPreviewLines?.(preview);
			return;
		}

		if (dragState.kind === 'resize-right' && dragState.lineId) {
			const exclude = new Set([dragState.lineId]);
			const baseEndMs =
				dragState.anchorOrigEndMs !== undefined
					? dragState.anchorOrigEndMs
					: dragState.anchorEffectiveEndMs;
			const rawEnd = Math.max(dragState.anchorOrigStartMs + 1, baseEndMs + rawDeltaMs);
			const snapped = snapTimestamp(rawEnd, exclude, dragState.initialLines, altPressed);
			activeSnap = snapped.target;

			// Clamp explicitly so right edge never exceeds the next line's timestamp
			let clampedEnd = snapped.ms;
			if (dragState.nextLineStartMs !== null) {
				clampedEnd = Math.min(clampedEnd, dragState.nextLineStartMs);
			}
			if (durationMs > 0) {
				clampedEnd = Math.min(clampedEnd, durationMs);
			}
			clampedEnd = Math.max(dragState.anchorOrigStartMs + 1, Math.round(clampedEnd));

			const preview = clampMoveOrResize(
				dragState.initialLines,
				dragState.lineId,
				dragState.anchorOrigStartMs,
				clampedEnd,
				{ durationMs: durationMs > 0 ? durationMs : undefined, preventOverlap: true }
			);
			onPreviewLines?.(preview);
			return;
		}

		if (
			dragState.kind === 'word-start' &&
			dragState.lineId &&
			dragState.wordIndex !== undefined
		) {
			const rawTarget = Math.max(0, dragState.anchorOrigStartMs + rawDeltaMs);
			const snapped = snapTimestamp(rawTarget, new Set(), dragState.initialLines, altPressed);
			activeSnap = snapped.target;
			const preview = adjustWordStart(
				dragState.initialLines,
				dragState.lineId,
				dragState.wordIndex,
				snapped.ms,
				{ linkPrevEnd: !e.shiftKey, maxEndMs: dragState.anchorEffectiveEndMs }
			);
			onPreviewLines?.(preview);
			return;
		}

		if (dragState.kind === 'word-end' && dragState.lineId && dragState.wordIndex !== undefined) {
			const baseEndMs =
				dragState.anchorOrigEndMs !== undefined
					? dragState.anchorOrigEndMs
					: dragState.anchorOrigStartMs + 1;
			const rawTarget = baseEndMs + rawDeltaMs;
			const snapped = snapTimestamp(rawTarget, new Set(), dragState.initialLines, altPressed);
			activeSnap = snapped.target;
			const preview = adjustWordEnd(
				dragState.initialLines,
				dragState.lineId,
				dragState.wordIndex,
				snapped.ms,
				{ maxEndMs: dragState.anchorEffectiveEndMs }
			);
			onPreviewLines?.(preview);
			return;
		}

		if (dragState.kind === 'word-move' && dragState.lineId && dragState.wordIndex !== undefined) {
			const rawTarget = dragState.anchorOrigStartMs + rawDeltaMs;
			const snapped = snapTimestamp(rawTarget, new Set(), dragState.initialLines, altPressed);
			activeSnap = snapped.target;
			const appliedDelta = Math.round(snapped.ms - dragState.anchorOrigStartMs);
			const preview = moveWordSegment(
				dragState.initialLines,
				dragState.lineId,
				dragState.wordIndex,
				appliedDelta,
				{ maxEndMs: dragState.anchorEffectiveEndMs }
			);
			onPreviewLines?.(preview);
		}
	}

	function finishDrag(e: PointerEvent, cancelled: boolean): void {
		if (!dragState || e.pointerId !== dragState.pointerId) return;
		const state = dragState;
		dragState = null;
		isDragging = false;
		activeSnap = null;
		marquee = null;

		if (containerEl?.hasPointerCapture(e.pointerId)) {
			containerEl.releasePointerCapture(e.pointerId);
		}

		if (state.kind === 'marquee') {
			if (!state.started && !cancelled && !state.hadModifier) {
				onClearSelection?.();
			}
			return;
		}

		if (state.started) {
			if (cancelled) {
				onCancelTransaction?.();
			} else {
				const label =
					state.kind === 'move'
						? state.dragSelectedIds.size > 1
							? 'Move selected lines'
							: 'Move line'
						: state.kind === 'resize-left'
							? 'Adjust line start'
							: state.kind === 'resize-right'
								? state.anchorOrigEndMs === undefined
									? 'Set line end'
									: 'Adjust line end'
								: state.kind === 'word-start'
									? 'Adjust word start'
									: state.kind === 'word-end'
										? 'Adjust word end'
										: 'Move word';
				onCommitTransaction?.(label);
			}
		} else if (
			!cancelled &&
			state.kind === 'move' &&
			state.lineId &&
			state.wasAlreadySelected &&
			!state.hadModifier &&
			selectedLineIds.size > 1
		) {
			// Clicked without dragging on an already multi-selected clip -> narrow selection to this clip
			onSelectLine?.(state.lineId, 'replace');
		}
	}

	function handleTrackDoubleClick(e: MouseEvent): void {
		if (!containerEl) return;
		// Only trigger on empty track background (clips stop propagation)
		const { x } = getLocalCoords(e.clientX, e.clientY);
		const rawMs = Math.max(0, Math.round(pxToMs(x, drawScale)));
		const snapped = snapTimestamp(rawMs, new Set(), lines, e.altKey);
		const targetMs =
			durationMs > 0 ? Math.min(durationMs, Math.max(0, snapped.ms)) : Math.max(0, snapped.ms);
		const addedId = onAddLineAt?.(Math.round(targetMs));
		if (typeof addedId === 'string') {
			editingLineId = addedId;
			editingText = '';
		}
	}

	function handleWindowKeyDown(e: KeyboardEvent): void {
		if (e.key === 'Escape' && dragState && dragState.started) {
			e.preventDefault();
			const ptrId = dragState.pointerId;
			dragState = null;
			isDragging = false;
			activeSnap = null;
			marquee = null;
			if (containerEl?.hasPointerCapture(ptrId)) {
				containerEl.releasePointerCapture(ptrId);
			}
			onCancelTransaction?.();
		}
	}

	function snapLabel(source: SnapTarget['source']): string {
		switch (source) {
			case 'playhead':
				return 'PLAYHEAD';
			case 'clip-start':
			case 'clip-end':
				return 'CLIP';
			case 'vad-start':
			case 'vad-end':
				return 'VAD';
			case 'bpm-grid':
				return 'BPM';
		}
	}
</script>

<svelte:window onkeydown={handleWindowKeyDown} />

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
	bind:this={containerEl}
	role="region"
	aria-label="Lyrics clip track"
	class="relative w-full touch-none select-none overflow-hidden border-t border-slate-800 bg-[#0d111a] {isDragging
		? 'cursor-grabbing'
		: 'cursor-crosshair'} {className}"
	style:height="{height}px"
	onpointerdown={handleTrackPointerDown}
	onpointermove={handleTrackPointerMove}
	onpointerup={(e) => finishDrag(e, false)}
	onpointercancel={(e) => finishDrag(e, true)}
	ondblclick={handleTrackDoubleClick}
>
	<!-- Subtle horizontal track lane guide -->
	<div
		class="pointer-events-none absolute inset-x-0 top-1/2 border-t border-slate-800/40"
	></div>

	{#if lines.length === 0}
		<div
			class="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-slate-500"
		>
			Double-click anywhere on the track to add a lyrics line
		</div>
	{/if}

	<!-- Clips -->
	{#each visibleClips as item (item.line.id)}
		{@const line = item.line}
		{@const geom = item.geom}
		{@const fp = line.formatProps}
		{@const isEditing = editingLineId === line.id}
		{@const borderTone = item.hasError
			? 'border-rose-500 ring-1 ring-rose-500/40'
			: item.isSelected
				? 'border-emerald-400 ring-1 ring-emerald-400/50'
				: item.isLowConfidence
					? 'border-amber-400/90'
					: 'border-cyan-500/60 hover:border-cyan-400/90'}
		{@const bgTone = item.hasError
			? 'bg-rose-950/55'
			: item.isSelected
				? 'bg-emerald-950/65'
				: item.isLowConfidence
					? 'bg-amber-950/45'
					: 'bg-slate-900/90 hover:bg-slate-800/90'}

		<!-- Clip outer box -->
		<div
			role="button"
			tabindex="0"
			aria-label="Lyrics line {item.index + 1}: {line.text || '(empty)'}"
			aria-pressed={item.isSelected}
			class="group absolute top-2 bottom-2 flex touch-none flex-col justify-between overflow-visible rounded-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 {geom.isOpenEnd
				? ''
				: `border ${borderTone} ${bgTone}`} {isDragging ? 'cursor-grabbing' : 'cursor-grab'}"
			style:left="{geom.leftPx}px"
			style:width="{item.visualWidthPx}px"
			onpointerdown={(e) => handleClipPointerDown(e, item, 'move')}
			ondblclick={(e) => {
				e.stopPropagation();
				startInlineEdit(line);
			}}
			onkeydown={(e) => {
				if (e.key === 'Enter' && !isEditing) {
					e.preventDefault();
					startInlineEdit(line);
				}
			}}
		>
			{#if geom.isOpenEnd}
				<!-- Open-end visual: dashed translucent gradient extension + solid start head -->
				<div
					class="pointer-events-none absolute inset-0 rounded-md border border-dashed {item.hasError
						? 'border-rose-500/80 bg-gradient-to-r from-rose-950/65 via-rose-950/30 to-transparent'
						: item.isSelected
							? 'border-emerald-400/80 bg-gradient-to-r from-emerald-950/75 via-emerald-950/35 to-transparent'
							: item.isLowConfidence
								? 'border-amber-400/75 bg-gradient-to-r from-amber-950/55 via-amber-950/25 to-transparent'
								: 'border-cyan-500/50 bg-gradient-to-r from-cyan-950/60 via-slate-900/35 to-transparent'}"
				></div>
				<!-- Solid start badge anchor -->
				<div
					class="pointer-events-none absolute inset-y-0 left-0 w-1.5 rounded-l-md {item.hasError
						? 'bg-rose-500'
						: item.isSelected
							? 'bg-emerald-400'
							: item.isLowConfidence
								? 'bg-amber-400'
								: 'bg-cyan-400'}"
				></div>
			{/if}

			<!-- Left resize handle (hidden in compactMode < 28px) -->
			{#if !geom.compactMode && !isEditing}
				<div
					role="presentation"
					class="absolute inset-y-0 -left-1 z-20 w-2.5 touch-none cursor-ew-resize rounded-l hover:bg-cyan-400/30"
					title="Drag to adjust start timestamp (Alt to bypass snap)"
					onpointerdown={(e) => handleClipPointerDown(e, item, 'resize-left')}
				></div>
			{/if}

			<!-- Right resize handle (hidden in compactMode < 28px; creates endTimestamp on open-end clips!) -->
			{#if !geom.compactMode && !isEditing}
				<div
					role="presentation"
					class="absolute inset-y-0 -right-1 z-20 w-2.5 touch-none cursor-ew-resize rounded-r hover:bg-cyan-400/30"
					title={geom.isOpenEnd
						? 'Drag to set explicit end timestamp (Alt to bypass snap)'
						: 'Drag to adjust end timestamp (Alt to bypass snap)'}
					onpointerdown={(e) => handleClipPointerDown(e, item, 'resize-right')}
				></div>
			{/if}

			<!-- Clip content -->
			<div
				class="relative z-10 flex h-full flex-col justify-between overflow-hidden px-2 pt-1 {item.showWordTicks &&
				fp?.words &&
				!isEditing
					? 'pb-6'
					: 'pb-1'}"
			>
				<!-- Top row: index + text or inline editor -->
				{#if isEditing}
					<input
						bind:this={editInputEl}
						bind:value={editingText}
						type="text"
						aria-label="Edit lyrics text"
						class="h-6 min-w-[140px] rounded border border-cyan-400 bg-slate-950 px-1.5 text-xs text-slate-100 shadow-lg focus:outline-none"
						onpointerdown={(e) => e.stopPropagation()}
						ondblclick={(e) => e.stopPropagation()}
						onkeydown={(e) => {
							e.stopPropagation();
							if (e.key === 'Enter') {
								e.preventDefault();
								commitInlineEdit();
							} else if (e.key === 'Escape') {
								e.preventDefault();
								cancelInlineEdit();
							}
						}}
						onblur={commitInlineEdit}
					/>
				{:else}
					<div class="flex items-center gap-1 overflow-hidden">
						{#if item.visualWidthPx >= 36}
							<span class="shrink-0 font-mono text-[10px] text-slate-400">
								{item.index + 1}
							</span>
						{/if}
						<span
							class="truncate text-xs font-medium {item.isSelected
								? 'text-emerald-100'
								: 'text-slate-100'}"
							title={line.text}
						>
							{line.text || '…'}
						</span>
					</div>
				{/if}

				<!-- Bottom metadata row: subtle format props & status badges -->
				{#if item.visualWidthPx >= 42 && !isEditing}
					<div class="flex items-center gap-1 overflow-hidden text-[10px] text-slate-400">
						{#if item.hasError}
							<span class="inline-flex shrink-0 items-center text-rose-400" title="Validation error">
								<OctagonX class="h-3 w-3" />
							</span>
						{:else if item.isLowConfidence}
							<span
								class="inline-flex shrink-0 items-center gap-0.5 text-amber-400"
								title="Low alignment confidence ({Math.round((line.confidence ?? 0) * 100)}%)"
							>
								<TriangleExclamationPoint class="h-3 w-3" />
							</span>
						{/if}

						{#if fp?.align === 'left'}
							<span class="shrink-0 text-slate-400" title="Align left">
								<TextAlignStart class="h-3 w-3" />
							</span>
						{:else if fp?.align === 'center'}
							<span class="shrink-0 text-slate-400" title="Align center">
								<TextAlignCenter class="h-3 w-3" />
							</span>
						{:else if fp?.align === 'right'}
							<span class="shrink-0 text-slate-400" title="Align right">
								<TextAlignEnd class="h-3 w-3" />
							</span>
						{/if}

						{#if fp?.speaker}
							<span
								class="inline-flex max-w-[72px] shrink-0 items-center gap-0.5 truncate rounded bg-slate-800/90 px-1 py-0.25 text-[9px] text-cyan-300"
								title="Speaker: {fp.speaker}"
							>
								<User class="h-2.5 w-2.5 shrink-0" />
								<span class="truncate">{fp.speaker}</span>
							</span>
						{/if}

						{#if fp?.isBackground}
							<span
								class="shrink-0 rounded bg-indigo-950/90 px-1 text-[9px] text-indigo-300"
								title="Background vocal"
							>
								BG
							</span>
						{/if}

						{#if fp?.words && fp.words.length > 0}
							<span
								class="inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-950/80 px-1 text-[9px] text-emerald-300"
								title="{fp.words.length} word timings"
							>
								<Sparkles class="h-2.5 w-2.5" />
								{fp.words.length}
							</span>
						{/if}

						{#if geom.isOpenEnd}
							<span class="ml-auto shrink-0 font-mono text-[9px] text-slate-500">open</span>
						{/if}
					</div>
				{/if}
			</div>

			<!-- Interactive word-timing band for a single selected clip: drag the ticks to retime words -->
			{#if item.showWordTicks && fp?.words && !isEditing}
				<div
					role="presentation"
					class="absolute inset-x-0 bottom-0 z-20 h-5 touch-none overflow-hidden rounded-b-md bg-emerald-950/40"
					onpointerdown={(e) => e.stopPropagation()}
				>
					{#each fp.words as w, wIdx (wIdx)}
						{@const isLastWord = wIdx === fp.words.length - 1}
						{@const effectiveWordEndMs =
							w.endMs ?? fp.words[wIdx + 1]?.startMs ?? geom.effectiveEndMs}
						{@const segStartPx = msToPx(w.startMs, drawScale) - geom.leftPx}
						{@const segEndPx = msToPx(effectiveWordEndMs, drawScale) - geom.leftPx}
						{@const clampedSegLeft = Math.max(0, segStartPx)}
						{@const clampedSegWidth = Math.max(0, Math.min(item.visualWidthPx, segEndPx) - clampedSegLeft)}
						{@const isHoveredWord = hoveredWord?.lineId === line.id && hoveredWord.wordIndex === wIdx}
						{@const isDraggingThisWord =
							activeWordDrag?.lineId === line.id && activeWordDrag.wordIndex === wIdx}
						{@const nextGapMs =
							!isLastWord && w.endMs !== undefined ? fp.words[wIdx + 1].startMs - w.endMs : null}
						{@const hasGapAfter = isLastWord || (nextGapMs !== null && nextGapMs > WORDS_LINK_TOLERANCE_MS)}

						{#if segEndPx >= 0 && segStartPx <= item.visualWidthPx}
							<!-- Word segment body: drag to slide the whole span (moveWordSegment) -->
							<div
								role="presentation"
								class="absolute inset-y-0 touch-none cursor-grab overflow-hidden transition-colors {isDraggingThisWord &&
								activeWordDrag?.kind === 'word-move'
									? 'bg-amber-400/30'
									: isHoveredWord
										? 'bg-emerald-400/30'
										: 'bg-emerald-400/10'}"
								style:left="{clampedSegLeft}px"
								style:width="{clampedSegWidth}px"
								title="「{w.text}」 {formatMsToTimestamp(w.startMs)} – {formatMsToTimestamp(
									effectiveWordEndMs
								)}"
								onpointerenter={() => (hoveredWord = { lineId: line.id, wordIndex: wIdx })}
								onpointerleave={() => (hoveredWord = null)}
								onpointerdown={(e) => handleWordPointerDown(e, item, wIdx, 'word-move')}
							>
								{#if clampedSegWidth >= 22}
									<span
										class="pointer-events-none block truncate px-0.5 text-[9px] leading-5 text-emerald-200/80"
									>
										{w.text}
									</span>
								{/if}
							</div>
						{/if}

						<!-- Word start tick handle: sharp visual line, wide 10px hit zone (adjustWordStart) -->
						{#if segStartPx >= -5 && segStartPx <= item.visualWidthPx + 5}
							<div
								role="presentation"
								class="absolute inset-y-0 z-30 -ml-[5px] w-2.5 touch-none cursor-ew-resize"
								style:left="{segStartPx}px"
								title="Drag to adjust word start (Shift: detach from previous word, Alt: bypass snap)"
								onpointerenter={() => (hoveredWord = { lineId: line.id, wordIndex: wIdx })}
								onpointerleave={() => (hoveredWord = null)}
								onpointerdown={(e) => handleWordPointerDown(e, item, wIdx, 'word-start')}
							>
								<div
									class="mx-auto h-full {isDraggingThisWord && activeWordDrag?.kind === 'word-start'
										? 'w-[3px] bg-amber-300'
										: isHoveredWord
											? 'w-[3px] bg-amber-300/70'
											: 'w-0.5 bg-emerald-300/85'}"
								></div>
							</div>
						{/if}

						<!-- Word end tick handle: only for an explicit end with a real gap before the next word (adjustWordEnd) -->
						{#if w.endMs !== undefined && hasGapAfter}
							{@const segEndHandlePx = msToPx(w.endMs, drawScale) - geom.leftPx}
							{#if segEndHandlePx >= -5 && segEndHandlePx <= item.visualWidthPx + 5}
								<div
									role="presentation"
									class="absolute inset-y-0 z-30 -ml-[5px] w-2.5 touch-none cursor-ew-resize"
									style:left="{segEndHandlePx}px"
									title="Drag to adjust word end (Alt: bypass snap)"
									onpointerenter={() => (hoveredWord = { lineId: line.id, wordIndex: wIdx })}
									onpointerleave={() => (hoveredWord = null)}
									onpointerdown={(e) => handleWordPointerDown(e, item, wIdx, 'word-end')}
								>
									<div
										class="mx-auto h-full {isDraggingThisWord &&
										activeWordDrag?.kind === 'word-end'
											? 'w-[3px] bg-amber-300'
											: isHoveredWord
												? 'w-[3px] bg-amber-300/70'
												: 'w-0.5 bg-emerald-300/85'}"
									></div>
								</div>
							{/if}
						{/if}
					{/each}
				</div>
			{/if}
		</div>
	{/each}

	<!-- Rectangular marquee selection overlay -->
	{#if marquee}
		{@const left = Math.min(marquee.startX, marquee.currentX)}
		{@const top = Math.min(marquee.startY, marquee.currentY)}
		{@const width = Math.abs(marquee.currentX - marquee.startX)}
		{@const rectH = Math.abs(marquee.currentY - marquee.startY)}
		<div
			class="pointer-events-none absolute z-30 rounded-sm border border-cyan-400/90 bg-cyan-400/15"
			style:left="{left}px"
			style:top="{top}px"
			style:width="{width}px"
			style:height="{rectH}px"
		></div>
	{/if}

	<!-- Active magnetic snap guide line -->
	{#if snapGuidePx !== null && activeSnap}
		<div
			class="pointer-events-none absolute inset-y-0 z-30 w-px bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.8)]"
			style:left="{snapGuidePx}px"
		>
			<span
				class="absolute top-0.5 left-1 rounded bg-amber-500/90 px-1 py-0.25 font-mono text-[9px] font-semibold text-slate-950"
			>
				{snapLabel(activeSnap.source)}
			</span>
		</div>
	{/if}

	<!-- Floating pill showing the word + exact timestamp currently being dragged -->
	{#if dragFeedback}
		{@const pillX = msToPx(dragFeedback.ms, drawScale)}
		<div
			class="pointer-events-none absolute z-40 -translate-x-1/2 whitespace-nowrap rounded bg-amber-500/95 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-950 shadow-lg"
			style:left="{pillX}px"
			style:bottom="32px"
		>
			「{dragFeedback.text}」 {dragFeedback.label}
		</div>
	{/if}
</div>
