// Runs before the page is drawn, so the saved theme is there from the first moment. An unknown name leaves the usual theme on.
try {
  document.documentElement.dataset.theme = JSON.parse(localStorage.getItem('theme') ?? '""');
} catch {
  /* The usual theme stays. */
}
