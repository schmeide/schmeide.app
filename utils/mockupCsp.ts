// Injects a strict Content-Security-Policy meta tag into static screen mockup HTML before
// rendering inside a sandboxed iframe (#343), ensuring zero scripts or external network requests.
export const MOCKUP_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:;";

const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${MOCKUP_CSP}" />`;
const EXISTING_CSP_META =
  /<meta\b[^>]*\bhttp-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi;

export const withMockupCsp = (html: string): string => {
  const cleaned = html.replace(EXISTING_CSP_META, "");
  if (/<head\b[^>]*>/i.test(cleaned)) {
    return cleaned.replace(/<head\b[^>]*>/i, (openTag) => `${openTag}${CSP_META}`);
  }
  if (/<html\b[^>]*>/i.test(cleaned)) {
    return cleaned.replace(/<html\b[^>]*>/i, (openTag) => `${openTag}<head>${CSP_META}</head>`);
  }
  return `<!doctype html><html><head>${CSP_META}</head><body>${cleaned}</body></html>`;
};
