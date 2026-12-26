/** Files the page can show and edit as text. */
export function isTextPath(path: string): boolean {
  return /\.(md|mdx|json|html?|css|js|mjs|ts|tsx|jsx|txt|svg|xml|csv|tsv|ya?ml)$/i.test(path);
}
