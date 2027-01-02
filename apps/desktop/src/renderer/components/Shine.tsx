/**
 * Words with a light that runs across them while work is under way.
 *
 * The light is a second, brighter copy of the words seen through a soft window. The window slides one way and the
 * copy the other, so the bright words stand still while the window passes. Both are moved by transform alone, which
 * the window's compositor does by itself: nothing on the page is painted again for it.
 */
export function Shine({ text }: { text: string }) {
  return (
    <span className="shine ambient">
      {text}
      <span className="glint" aria-hidden="true"><span data-text={text} /></span>
    </span>
  );
}
