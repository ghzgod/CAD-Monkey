// Icon sprite, ported from the design mockup, plus a mute glyph.
const s = ( id, body, sw = 1.75, extra = '' ) => `<symbol id="${ id }" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${ sw }" stroke-linecap="round" stroke-linejoin="round" ${ extra }>${ body }</symbol>`;

export const SPRITE = `<svg width="0" height="0" style="position:absolute" aria-hidden="true">
${ s( 'i-open', '<path d="M12 15V4"/><path d="m7.5 8.5 4.5-4.5 4.5 4.5"/><path d="M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>' ) }
${ s( 'i-box', '<path d="M21 8 12 3 3 8v8l9 5 9-5Z"/><path d="m3 8 9 5 9-5M12 13v8"/>' ) }
${ s( 'i-eye', '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>' ) }
${ s( 'i-eyeoff', '<path d="m3 3 18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6C3.9 8.4 2 12 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/>' ) }
${ s( 'i-gear', '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>' ) }
${ s( 'i-sun', '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>' ) }
${ s( 'i-moon', '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/>' ) }
${ s( 'i-vol', '<path d="M11 5 6 9H2v6h4l5 4Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>' ) }
${ s( 'i-mute', '<path d="M11 5 6 9H2v6h4l5 4Z"/><path d="m22 9-6 6M16 9l6 6"/>' ) }
${ s( 'i-check', '<path d="M20 6 9 17l-5-5"/>', 2.25 ) }
${ s( 'i-load', '<path d="M21 12a9 9 0 1 1-6.2-8.6"/>', 2.25 ) }
${ s( 'i-dot', '<circle cx="12" cy="12" r="3"/>', 2 ) }
${ s( 'i-alert', '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>', 2 ) }
${ s( 'i-info', '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>', 2 ) }
${ s( 'i-x', '<path d="M18 6 6 18M6 6l12 12"/>', 2 ) }
${ s( 'i-undo', '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-4"/>' ) }
${ s( 'i-redo', '<path d="m15 14 5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h4"/>' ) }
${ s( 'i-wand', '<path d="m15 4 5 5L8 21l-5-5Z"/><path d="M14 9l1 1M19 2v2M22 5h-2"/>' ) }
${ s( 'i-dice', '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1" fill="currentColor"/><circle cx="16" cy="16" r="1" fill="currentColor"/><circle cx="12" cy="12" r="1" fill="currentColor"/>' ) }
${ s( 'i-grid', '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>' ) }
${ s( 'i-replay', '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>' ) }
${ s( 'i-back', '<path d="M19 12H5M12 19l-7-7 7-7"/>' ) }
${ s( 'i-rot', '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>' ) }
${ s( 'i-flip', '<path d="M7 4v16M17 4v16M3 8l4-4 4 4M13 16l4 4 4-4"/>' ) }
</svg>`;

export const icon = ( id ) => `<svg aria-hidden="true"><use href="#${ id }"/></svg>`;
