/** `text` made safe for HTML text and quoted attribute values (`& < > " '` become numeric character references). */
export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
