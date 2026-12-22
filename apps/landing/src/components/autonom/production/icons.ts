const svg = (p: string, c = "", a = "") =>
  '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="' +
  c +
  '"><path d="' +
  p +
  '"/>' +
  a +
  "</svg>";
export const icons = {
  menu: svg("M3 7h18M3 17h18"),
  arrow: svg("M4 12h16M13 5l7 7-7 7"),
  ext: svg("M5 19 19 5M6 5h13v13"),
  cross: svg("m6 6 12 12M6 18 18 6"),
  plus: svg("M4 12h16", "plus", '<path class="vertical" d="M12 4v16"/>'),
  zoom: svg("M10 7v6M7 10h6M16 16l5 5", "", '<circle cx="10" cy="10" r="7.5"/>'),
  tick: svg("m4 12 5 5L20 6"),
  win: '<svg fill="currentColor" aria-hidden="true" viewBox="0 0 20 20"><path d="M1 1h8v8H1zM11 1h8v8h-8zM1 11h8v8H1zM11 11h8v8h-8z"/></svg>',
  start: svg("M2 4H22V17H2ZM8 21h8M12 17v4"),
  line: svg("M12 16H2V4H19V7M6 20h6M9 16v4M15 10h7v11h-7zM18 18h1"),
  workshop: svg(
    "m12 2 5 2.7v5.6L12 13l-5-2.7V4.7zM7 4.7l5 3 5-3M12 8v5M7 10.3 2 13v5.7L7 22l5-3.3 5 3.3 5-3.3V13l-5-2.7M2 13l5 3 5-3 5 3 5-3M7 16v6m5-9v5.7m5-2.7v6",
  ),
  plant: svg("M2 21V10L9 6v5l7-4v5h1l1-9h3l1 18zM6 16v1m5-1v1m5-1v1"),
};
