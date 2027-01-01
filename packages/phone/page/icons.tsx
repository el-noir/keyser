// The few drawings the page needs, as plain outlines that take the colour of the text around them.
import type { ComponentChildren } from "preact";

const Icon = ({ children, size = 20, fill = false }: { children: ComponentChildren; size?: number; fill?: boolean }) => (
  <svg class="icon" width={size} height={size} viewBox="0 0 24 24" fill={fill ? "currentColor" : "none"} stroke={fill ? "none" : "currentColor"} stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{children}</svg>
);
type P = { size?: number };

export const Back = (p: P) => <Icon {...p}><path d="M15 5l-7 7 7 7" /></Icon>;
export const Chevron = (p: P) => <Icon {...p}><path d="M9 6l6 6-6 6" /></Icon>;
export const Send = (p: P) => <Icon {...p}><path d="M12 19V5M6 11l6-6 6 6" /></Icon>;
export const Stop = (p: P) => <Icon {...p} fill><rect x="7" y="7" width="10" height="10" rx="2" /></Icon>;
export const Check = (p: P) => <Icon {...p}><path d="M5 12.5l4.5 4.5L19 7.5" /></Icon>;
export const Cross = (p: P) => <Icon {...p}><path d="M6 6l12 12M18 6L6 18" /></Icon>;
export const Terminal = (p: P) => <Icon {...p}><rect x="3" y="4.5" width="18" height="15" rx="2.5" /><path d="M7.5 9.5l3 2.5-3 2.5M13 15h3.5" /></Icon>;
export const Pencil = (p: P) => <Icon {...p}><path d="M4 20l1-4.5L16.5 4a2 2 0 013 0l.5.5a2 2 0 010 3L8.5 19 4 20zM14.5 6l3.5 3.5" /></Icon>;
export const Globe = (p: P) => <Icon {...p}><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.5 2.6 3.5 5.4 3.5 8.5s-1 5.9-3.5 8.500c-2.5-2.6-3.5-5.4-3.5-8.500s1-5.9 3.5-8.500z" /></Icon>;
export const Folder = (p: P) => <Icon {...p}><path d="M3.5 7a2 2 0 012-2h3.700l2.3 2.500h7a2 2 0 012 2V17a2 2 0 01-2 2h-13a2 2 0 01-2-2V7z" /></Icon>;
export const Bookmark = (p: P) => <Icon {...p}><path d="M7 4h10a1 1 0 011 1v15l-6-4-6 4V5a1 1 0 011-1z" /></Icon>;
export const Question = (p: P) => <Icon {...p}><circle cx="12" cy="12" r="8.5" /><path d="M9.7 9.500a2.4 2.4 0 114 1.800c-.900.7-1.7 1.2-1.7 2.400M12 16.800v.100" /></Icon>;
export const Warning = (p: P) => <Icon {...p}><path d="M12 4.500l8.5 14.500h-17L12 4.500zM12 10.500v4M12 17v.100" /></Icon>;
export const Computer = (p: P) => <Icon {...p}><rect x="3.5" y="5" width="17" height="11.5" rx="2" /><path d="M9 20h6M12 16.500V20" /></Icon>;
export const Proof = (p: P) => <Icon {...p}><path d="M12 3.500l7 2.500v5.500c0 4.3-2.8 7.5-7 9-4.2-1.5-7-4.7-7-9V6l7-2.500z" /><path d="M8.8 12l2.3 2.3 4.2-4.5" /></Icon>;
export const Spinner = ({ size = 16 }: P) => <svg class="icon spin" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 3.500a8.5 8.5 0 108.5 8.5" /></svg>;
/** Keyser's own mark: a K made of a terminal cursor and a prompt chevron. */
export const Mark = ({ size = 22 }: P) => <svg class="icon" width={size} height={size} viewBox="28 24 74 72" aria-hidden="true"><rect x="31" y="29" width="16" height="62" rx="2" fill="currentColor" /><path d="M90 29 L59 60 L90 91" fill="none" stroke="currentColor" stroke-width="15" /></svg>;
