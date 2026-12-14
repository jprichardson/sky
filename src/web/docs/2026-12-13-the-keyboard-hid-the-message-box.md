---
created: 2026-12-13
updated: 2026-12-13
---

# The keyboard hid the message box

Chat on a phone had three complaints that turned out to be one.
Old chats were in the way of a new one.
Sometimes a new chat would not take typing.
The keyboard covered half the screen as soon as Chat opened.

## What happened

It was watched in an iPhone simulator, with real touches and the page reporting its own measurements.

Tapping Chat opened a new chat, and the message box took the caret during that same tap.
A phone raises its keyboard for a caret placed during a tap, so the keyboard came up at once.

A phone's keyboard covers the foot of the page without resizing it.
The page stayed 812 tall while 409 of it showed.
The message box sits at the foot of the page, so it was behind the keys.
What showed above them was the top of the page: the header and the list of live chats.
Typing went into a box nobody could see.

With the first letter the phone shoved the whole page up to show the caret.
The header left the screen, a line of text slid under the clock, and the bar sat between the message box and the keys.

## The fix

**A chat opens with the keyboard down.**
Where a finger is the main way in (`client/shell/focusRaisesKeyboard.ts`), the chat page does not place the caret
when it opens.
A tap on the message box raises the keyboard.
A computer still opens a chat ready to type.

**The frame ends where the keyboard begins.**
`client/shell/useKeyboardFrame.ts` reads the height that shows from `visualViewport` and sets it on the root element
as `--sky-visible-height`, with `data-keyboard` as the mark.
`layout.css` gives the frame that height, so the header stays at the top and the message box sits on the keys.
`BottomBar.css` takes the bar away while the keyboard is up.
The chat's scroll area watches its own height as well as its content's (`useFollow`), so the last line of the
conversation stays in view when the area gets shorter.
Only the chat page calls the hook. Other screens keep what they did before.

**The page is in shape before the keyboard starts.**
This part took the longest, because the phone also pans the page when a tapped field is behind the keys.

- Putting the page back when the pan is reported does not work.
  The report arrives about 300 ms late, so the page jumps away and back.
- Putting it back on every frame is not enough either.
  The pan is an animation laid over the page's position, and undoing its target leaves the rest of it running:
  the page then slides in from below as the keyboard rises.
  The hook still does this, as the fallback for a pan it could not prevent.
- Fitting the frame when the keyboard reports its height is a race.
  The phone decides whether to pan from where the field sat when it last heard from the page.
  The page's new shape reached it in time in two runs out of three.

What works every time: the phone has nothing to pan to if the field is above the keys when the caret goes in.
So the keyboard's height is remembered from its last visit, per page size (`sky-keyboard:<width>x<height>` in this
browser's storage; a browser tab and the installed app differ).
A first tap on the message box is answered by the page (`client/chat/useTapToWrite.ts`): it gives the frame its
keyboard-up shape from that height (`expectKeyboard`), cancels the click the phone would have made of the tap, and
places the caret itself.
The keyboard then rises under a message box that is already in place.

Once the box has the caret, taps go to the phone as usual, so a tap inside the text places the caret there.

## Smaller things found on the way

- The frame was `100vh` tall.
  In a phone's browser, outside the installed app, that is taller than what shows, so the bar covered the lower
  half of the message box. It is `100dvh` now.
- A tap on the padding around the line of text did nothing. The whole box takes the tap now, on a computer too.
- A finger resting on a tab of the bar selected its word. The bar's text can no longer be selected.
- The Send button's hint explains Enter and Shift+Enter. A phone has neither, and its hover stays on a button
  long after the tap, so the hint is off where the keys are on screen.

## What is not covered

- The first keyboard on a device has no remembered height. The frame fits when the keyboard reports in, and the
  page may slide once.
- A tablet with keys attached raises no keyboard. The page takes the keyboard-up shape for under a second after a
  first tap, gives it back, and stops expecting one until a keyboard does appear.
- A long press on the message box is the phone's own gesture, and can still slide the page.
- A phone does not tell a page how far its keyboard has risen. The message box jumps to its place and the
  keyboard arrives under it. It cannot ride the keys up.
- On a phone three buttons sit beside the text, which leaves it about 175 points of width.
  A message gets tall quickly there. That layout is unchanged.

## Checking it again

A desktop browser has no keyboard, so `service/handler/http-chat-phone-keyboard-e2e_test.ts` describes a phone to
the browser and shortens `visualViewport` itself.
That covers the page's side: the quiet opening, the tap, the frame, the bar, the last line, and a tap no keyboard
answers.
The phone's side needs a real keyboard: an iPhone, or a simulator driven by real touches.
A simulator's Safari under WebDriver never raises its keyboard.

## Later the same day: a long message bounced the page

On a phone, a message long enough to fill its box made the page bounce at every keystroke.

The message box grows to eight lines.
Between the header and the keys there is room for about six, so the box ran past the keys and the conversation
above it shrank to nothing.
Once the caret's line was behind the keys, the phone panned the page some 20 points at each keystroke to reach
it, and the hook put the page back on the next frame.

It did not show in a simulator at its own screen size, where the caret's line cleared the keys by two points.
A header made taller there brought it out: eight pans in eight keystrokes.

The box now stops growing while the conversation still has a strip (`client/chat/useComposerRoom.ts`).
It measures the room it has.
Its own text, the conversation's height and whatever spills out of their column add up to the same number
however much is written, so the limit does not chase the text as it grows.
The frame says so at once when it changes (`KEYBOARD_FRAME`), because the caret can be placed in the same tap.
A page still too tall for the frame scrolls inside it (`layout.css`) and no longer spills out of it.
The browser test writes a long message with the keyboard up and checks that the box stays above the keys.
