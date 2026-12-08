const paths = {
  orbit: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>',
  top: '<rect x="4" y="4" width="16" height="16" rx="2.5"/><circle cx="12" cy="12" r="2.2"/>',
  follow: '<path d="M12 3.5l6.5 16.5-6.5-3.8-6.5 3.8z"/>',
  reset: '<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5"/><path d="M3.5 3.5v5h5"/>',
  collisions: '<rect x="4" y="4" width="16" height="16" rx="1.5" stroke-dasharray="3 2.2"/><path d="M4 4l16 16"/>',
  help: '<circle cx="12" cy="12" r="8.5"/><path d="M9.7 9.6a2.4 2.4 0 1 1 3.3 2.2c-.6.3-1 .8-1 1.5v.4"/><path d="M12 16.8h.01"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  move: '<path d="M12 3v18M3 12h18"/><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>',
  rotate: '<path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v4.5h-4.5"/>',
  starter: '<rect x="5" y="6" width="14" height="10" rx="2"/><circle cx="8" cy="18" r="2"/><circle cx="16" cy="18" r="2"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6"/><path d="M6 7l1 12.5h10L18 7"/><path d="M9 7V4h6v3"/>',
  open: '<path d="M3.5 7.5V18a1.5 1.5 0 0 0 1.5 1.5h14a1.5 1.5 0 0 0 1.5-1.5V9a1.5 1.5 0 0 0-1.5-1.5h-7l-2-3H5A1.5 1.5 0 0 0 3.5 6z"/>',
  save: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5"/><path d="M4.5 19.5h15"/>',
  play: '<path d="M7 4.5v15l12-7.5z"/>',
  flag: '<path d="M5.5 21V4"/><path d="M5.5 4.5h11l-2.2 4 2.2 4h-11"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1.5"/>',
  code: '<path d="M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5M13.5 5l-3 14"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/>',
  field: '<rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="M12 5v14"/><circle cx="12" cy="12" r="2.5"/>',
  build: '<path d="M4 15h16v4H4zM7 11h10v4H7z"/><path d="M8 11V9.5M11 11V9.5M14 11V9.5M8 15v-1.5M12 15v-1.5M16 15v-1.5"/>',
  frame: '<path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15"/><circle cx="12" cy="12" r="3"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.500 12 21.500 12 18 18.500 12 18.500 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  panelLeft: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M9.5 5v14"/>',
  panelRight: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M14.5 5v14"/>',
  trail: '<path d="M4 18c3-7 5 3 8-5s5-4 8-7"/><circle cx="4" cy="18" r="1.5"/><circle cx="20" cy="6" r="1.5"/>',
  ruler: '<path d="M4 16L16 4l4 4L8 20z"/><path d="M9.5 10.5l2 2M12.5 7.5l1.5 1.5M6.5 13.5l1.5 1.5"/>',
  sliders: '<path d="M4 7h16M4 12h16M4 17h16"/><circle cx="9" cy="7" r="2" fill="#14171b"/><circle cx="15" cy="12" r="2" fill="#14171b"/><circle cx="11" cy="17" r="2" fill="#14171b"/>',
  batch: '<path d="M4 17l5-5 4 3 7-8"/><path d="M15 7h5v5"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  // Brand mark: top view of a two-wheeled robot
  mark: '<rect x="6" y="4.5" width="12" height="15" rx="3"/><path d="M3.5 9v6M20.5 9v6"/><circle cx="12" cy="9.5" r="1.6"/>',
};

export type IconName = keyof typeof paths;

export function icon(name: IconName, cls = "i"): string {
  return `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${paths[name]}</svg>`;
}
