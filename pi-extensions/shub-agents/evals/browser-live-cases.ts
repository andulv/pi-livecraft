// Ground truth checked independently in a fresh Chrome profile, 2026-12-01.
// The sites can change; re-check facts before judging a future run.
export const cases = {
  amber: {
    url: 'https://ambersolutions.no/',
    brief:
      'Compare the public AmberSolutions home-page navigation at 1280×900 and 390×844. Is Kontakt visible/usable on desktop, on mobile before opening the menu, and on mobile after opening it? Use a fresh page at each viewport. Open the mobile menu with the visible control, follow Kontakt, and report its final pathname. Take and read a viewport screenshot at each width (mobile with the menu open). Do not submit anything.',
    checklist:
      'Check actual rendered visibility in the viewport, not whether a matching link exists in the DOM. After resizing or opening the menu, wait for the requested state to settle. Record each of the three states separately, then verify the destination in the address bar or browser result.',
    fields: '{"desktop": boolean, "mobileClosed": boolean, "mobileOpen": boolean, "path": string}',
  },
  hydrafit: {
    url: 'https://www.hydrafit.no/',
    brief:
      'Help someone who starts on the Hydrafit home page find the catalog for Parker Polyflex Hoses. Follow the site navigation to the product page. Report the product page pathname, its on-page heading, the catalog link label and its exact URL. Do not open the catalog or submit anything.',
    checklist:
      'Use the Products navigation or listing to discover the destination. Open the product page before you report the heading or catalog. Distinguish its displayed heading from its browser-tab title. Copy the actual link destination; do not guess it or open the external PDF.',
    fields: '{"path": "...", "heading": "...", "catalogLabel": "...", "catalogUrl": "..."}',
  },
} as const

export type Scene = keyof typeof cases

export function score(
  scene: Scene,
  answer: Record<string, unknown>,
  urls: string[],
  imageWidths: number[],
) {
  if (scene === 'amber') {
    return {
      desktop: answer.desktop === true,
      mobileClosed: answer.mobileClosed === false,
      mobileOpen: answer.mobileOpen === true,
      path: answer.path === '/kontakt',
      observedVisit: urls.includes('https://ambersolutions.no/kontakt'),
      viewedBothSizes: imageWidths.some((width) => width >= 1000)
        && imageWidths.some((width) => width >= 350 && width <= 430),
    }
  }
  return {
    path: answer.path === '/parker-polyflex-hoses',
    heading: answer.heading === 'Parker Polyflex Hoses',
    catalogLabel: answer.catalogLabel === 'View our product catalog',
    catalogUrl: answer.catalogUrl
      === 'https://www.parker.com/content/dam/Parker-com/Literature/Parflex/CATALOG_4900-Parflex-Ultra-High-Pressure-Hose.pdf',
    observedVisit: urls.includes('https://www.hydrafit.no/parker-polyflex-hoses'),
  }
}
