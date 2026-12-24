// Answers that Google's rules stopped. Asking again changes nothing. One API writes the reasons small, the other one large.
import { asText } from '../../values.ts';

const reasons = new Set(['safety', 'recitation', 'language', 'prohibited_content', 'spii', 'blocklist', 'content_blocked']);
export const isBlocked = (code: unknown) => reasons.has(asText(code).toLowerCase());
