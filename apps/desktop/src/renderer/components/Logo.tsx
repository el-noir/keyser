/** A K made of a terminal cursor and a prompt chevron. */
export const Logo = ({ size = 17 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="28 24 74 72" aria-hidden>
    <rect x="31" y="29" width="16" height="62" rx="2" fill="currentColor" />
    <path d="M90 29 L59 60 L90 91" fill="none" stroke="currentColor" strokeWidth="15" />
  </svg>
);
