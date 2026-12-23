// Ready-made prompts for the menu of saved prompts. They only go into the message box, where the user can change them.
// Their names are texts of the interface. The prompts themselves are for the model, so they stay in English.
export const presets = [
  {
    name: 'preset.page',
    text: 'I attached an image of the page I want (a screenshot or a mockup). Build it as a static page in this project: index.html and style.css, semantic HTML, mobile-first responsive CSS, no external fonts, scripts, or CDNs (the preview and the screenshot tool cannot load them).\n\nThen check your work: use the screenshot tool for index.html at 1280x800 and at 390x844, compare with my image, and fix the differences you can see. Stop after three rounds and tell me what is still different.'
  },
  {
    name: 'preset.layout',
    text: 'Take a screenshot of index.html at 1280x800 and at 390x844 (use the screenshot tool). Look for layout problems: overflow, overlapping or cut-off elements, text that is too small or low in contrast, and spacing that is inconsistent. Fix them in the CSS with small edits, then take the screenshots again to confirm. Report what you changed.'
  },
  {
    name: 'preset.svg',
    text: 'Create an SVG graphic: [describe it: subject, style, colors, size]. Write it as a single self-contained .svg file in this project (viewBox set, no external references, readable structure with groups and comments, text converted to simple shapes or using a generic font stack). Then take a screenshot of it and refine it until it matches the description. Offer one alternative color variant.'
  },
  {
    name: 'preset.review',
    text: 'Review my uncommitted changes in this project. Call git_diff with view "stat" first, then read the diff in pages. Open a whole file only when the diff is not enough. Do not edit anything. Report a verdict, then findings most serious first, each with severity, path:line, the problem, and a concrete fix.'
  }
] as const;
