import '@testing-library/jest-dom/vitest';

// Polyfill Element.animate for Svelte transitions in jsdom
if (typeof Element.prototype.animate !== 'function') {
	Element.prototype.animate = function (_keyframes: Keyframe[] | PropertyIndexedKeyframes | null, _options?: number | KeyframeAnimationOptions) {
		return {
			onfinish: null as (() => void) | null,
			cancel: () => {},
			finish: function (this: { onfinish: (() => void) | null }) {
				if (this.onfinish) this.onfinish();
			},
			play: () => {},
			pause: () => {},
			reverse: () => {},
			persist: () => {},
			commitStyles: () => {},
			addEventListener: () => {},
			removeEventListener: () => {},
			dispatchEvent: () => true,
			get finished() { return Promise.resolve(this); },
			get ready() { return Promise.resolve(this); },
			// Trigger onfinish immediately so transitions complete synchronously
			...((() => {
				const anim = {} as any;
				queueMicrotask(() => { if (anim.onfinish) anim.onfinish(); });
				return anim;
			})()),
		} as unknown as Animation;
	};
}

// Newer Node versions define a `localStorage` that is undefined unless Node is
// started with a storage file, and it hides the one from jsdom.
if (!globalThis.localStorage) {
	const values = new Map<string, string>();
	Object.defineProperty(globalThis, 'localStorage', {
		configurable: true,
		value: {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => void values.set(key, String(value)),
			removeItem: (key: string) => void values.delete(key),
			clear: () => values.clear(),
			key: (index: number) => [...values.keys()][index] ?? null,
			get length() {
				return values.size;
			},
		} satisfies Storage,
	});
}
