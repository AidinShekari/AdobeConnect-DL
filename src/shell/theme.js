// Before the first drawing: HeroUI's colours hang on data-theme, and the main process says which look holds (nativeTheme).
const dark = matchMedia('(prefers-color-scheme: dark)');
const setTheme = () => { document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light'; };
dark.addEventListener('change', setTheme);
setTheme();
