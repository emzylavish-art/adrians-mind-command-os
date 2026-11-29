/** Keep the capture callback from the render that opened the camera. */
export function pinOpeningCallback<T>(
  state: { open: boolean; callback: T },
  open: boolean,
  current: T,
): { open: boolean; callback: T } {
  if (open && !state.open) return { open: true, callback: current };
  return { open, callback: state.callback };
}
