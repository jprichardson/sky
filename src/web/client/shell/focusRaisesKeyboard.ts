/**
 * True where a finger is the main way in: a phone or a tablet, where putting the caret in a text field
 * raises the on-screen keyboard over half the screen. A page that opens there leaves the keyboard down
 * until the person taps the field.
 */
export function focusRaisesKeyboard(): boolean {
  return window.matchMedia('(hover: none) and (pointer: coarse)').matches
}
