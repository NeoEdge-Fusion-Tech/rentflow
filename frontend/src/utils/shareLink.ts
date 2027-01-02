/** Copy a link to the clipboard, with a fallback for older browsers. */
export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand("copy");
    textarea.remove();
  }
}

/** The client's link to a shared quotation. */
export const quotationLink = (token: string) =>
  `${window.location.origin}/q/${token}`;
