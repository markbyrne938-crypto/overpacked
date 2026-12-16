/** Device facts the client adapts to. Read once at start. */
export const IS_TOUCH =
  typeof window !== 'undefined' &&
  (window.matchMedia?.('(pointer: coarse)').matches || navigator.maxTouchPoints > 0);

/** Phones and tablets get the lighter rendering defaults. */
export const IS_MOBILE = IS_TOUCH && window.matchMedia?.('(hover: none)').matches;

export function viewportSize() {
  const vv = window.visualViewport;
  return { w: Math.round(vv?.width ?? window.innerWidth), h: Math.round(vv?.height ?? window.innerHeight) };
}
