# 0026: Looks, a finished appearance to pick by eye

Drafted 2026-10-25; owner decided 2026-12-11; point 5 amended by the owner the same day (how a
look shows the stock it resembles). Amends [0014](0014-plugins-in-one-cli.md).

**Context.** A plugin is a mechanism: `color-lut` applies a `.cube`, `color-spaces` converts a
camera log, and grain adds grain, with every number a parameter. That suits experts and their
agents (0011), and by December the colour and finishing plugins covered most of what a colourist
needs (`color-*`, grain, the tone map). Even so, people and agents still got the result wrong. A film
look takes six plugins in one order (decode the space, balance and expose, curves, tone map,
encode, the display LUT, then grain), and a step out of place gives a double gamma or clipped
highlights. A person looking for a look doesn't know which mechanisms make it, but they know it
when they see it.

The owner looked at these sources on 2026-10-25:
- the Devault ASCII generator: ten styles and 14 presets over a few mechanisms;
- Banknote Engraving, a Figma shader the owner wrote;
- how After Effects is sold: aescripts sells effects named by result, Motion Array sells presets
  by type and mood, and shaders.com gives away MIT components and sells 1,000+ finished shaders
  made from them.

On 2026-12-11 the owner added film emulation: open sources of film LUTs and stock models (Spectral
Film LUT, Pat David's HaldCLUTs and others), and paid apps such as GRKU that sell film looks.

After Effects has three layers: an effect (the mechanism), a preset (an effect with settings,
applied in one click) and a template (a whole project). Shaderera had the first and the last
(plugins and films), and no preset.

**Decisions.**

1. **Three nouns: Film, Look, Plugin.**
   - A **film** is a whole project, forkable when its source is shared (0020).
   - A **look** is a finished appearance, picked by eye: "Warm negative", "Tungsten night",
     "Banknote", "Old monitor". It is applied to work you already have and changes how the
     picture looks, not what is in it.
   - A **plugin** is a mechanism.
   - The word is *look*, as colourists use it (Resolve, Dehancer, ACES's Look Modification
     Transform). *Template* stays retired (0020), and *preset* stays the word for data that
     carries no taste.
2. **A plugin is one mechanism, never two of the same.** A new style is a new look, not a new
   plugin. A new plugin is made only when no plugin has the mechanism, meaning it needs another
   pass or other inputs.
3. **Plugins are technique or plumbing.** A technique plugin carries taste and is added only when
   the person asks. A plumbing plugin carries none, and an agent may add one unasked (unchanged).
4. **A look is an item of type `look`, in the one CLI.**
   - It is data: settings for the plugins it `requires`, any data files those plugins read (a
     LUT, a curve), and a preview. It has no code of its own.
   - `shaderera add <look>` adds the plugins it requires and copies its files in. From then on
     they are the project's own, like every copied plugin (0014, point 3).
   - Applying it is the plugins' job, in the right order, so that using a look takes one call in
     `render(t)`. Where no plugin yet runs a look's whole chain (a film look: grade, LUT, grain,
     halation), that plugin is made as plumbing, once, with the first look that needs it.
   - Looks may repeat each other, since they cost little to make. Plugins may not (point 2).
5. **A look is named by its result,** with no category prefix, so it can't be mistaken for a
   plugin: `warm-negative`, `banknote`, `old-monitor`. It never takes a brand's or a title's
   name: no film stock, maker or film title.
   - **The stock it resembles is shown, in words.** People find a film look by the stock they know
     ("the Portra one"), not by our name for it. A look may say which stock it resembles in an
     optional `resembles` field of its label, `{ "maker": "Kodak", "stock": "Portra 400" }`.
     Its badge, its card and the site show the stock name big in our own type with a small **LOOK**
     beside it ("PORTRA 400 LOOK"); the site may filter by maker. The word LOOK stays: the bare
     stock name on a badge would claim the look is the maker's film.
   - **Never a maker's logo, box art or trade dress,** and never a claim that the look is that stock
     or is endorsed by its maker. The maker owns the logo and the packaging; a name used to say what
     a look resembles is ours to write ([TRADEMARKS.md](../../TRADEMARKS.md)). The owner weighed
     showing the bare name and makers' logos, as some film-look apps do, and chose this instead.
6. **Looks live in a public repository, `shaderera/looks`, not in this one.**
   - This repository stays MIT throughout. Looks carry their sources' licences, and some of those
     are not MIT, for example CC BY-SA.
   - Every look names its licence in `licence`, and in `source` the upstream it came from (origin
     at a pinned revision, and its terms and attribution), as media does. A look made by the team
     has `source.origin` of the team, and is MIT.
   - Looks are built into the same `/r` as plugins, and `shaderera add` treats them alike.
7. **What may be a look.** A source must have a known licence that allows redistribution. A look
   built from it keeps that licence and its attribution, and says what was changed. Sources that
   forbid redistribution or resale (spektrafilm's LUTs, Fujifilm's own LUTs) and sources whose
   licence is unclear are not looks. People bring those in themselves, as their own files, through
   `color-lut`.
8. **Looks are free for now, but in a shape a paywall can be added to later.**
   - A look's files are versioned and fetched from `/r` like any plugin's. The index records each
     version's sha256, and `resolve` checks the files against it. A look never fetches anything
     while a film renders, so renders stay offline and deterministic.
   - A paid look, if ever decided, would be the same item served only with a token. The
     only change would be that fetch sending one. Nothing about payment is built now.
   - Anything released under an open licence stays free: those licences cannot be withdrawn. A
     paywall could only ever cover new looks made by the team.
   - Plugins are never sold (unchanged).
9. **An agent adds a look only when the person asks** for it by name or by what it looks like. A
   look carries taste, so 0011 holds: the person picks the taste, and the engine never brings its
   own. Adding a look changes no picture until the film's code calls it.
10. **The `look-*` plugins are renamed**, since they are mechanisms and *look* is now the other
    noun. The category Looks becomes Post, and each `look-<thing>` becomes `post-<thing>`, except
    `look-tonemap`, which becomes `color-tonemap` beside the other colour plugins. There are no
    aliases and no old names kept (no backward compatibility).

**Not now, and what starts each.**
- **Paid looks** (checkout, who owns what, tokens): when the owner decides to sell, after the free
  looks show demand.
- **Looks from outside the team**, with credit: when the official looks have shown the format
  works.
- **Porting the shaders.com component catalog (MIT, 200+)**: cut by the owner on 2026-10-25.
  Plugins come from what films need, as before.
- **Simulations (boids, reaction-diffusion, frame feedback)**: when the engine can give them the
  same frame at the same t, since they carry state from frame to frame.

**Consequences.**
- The glossary gains **Look** and **Technique plugin**, and **Plugin** says looks are the other
  kind of item.
- `apps/cli/src/registry/item.ts` gains type `look`. A look's `requires` must name at least one
  plugin, and the category Looks becomes Post. A look's label may carry `resembles`
  (`maker` and `stock`, both strings), and only a look's.
- The site builds `/r` from `shaderera/looks` as well as `packages/plugins/`.
- Every look has a preview rendered by its own plugins, like every plugin (0014, point 5).
- The rename of the `look-*` plugins is its own change, with every doc, guide and test that names
  them.
- shaderera.com gains a Looks tab and, on a film, "use this look". That work is in the site's
  repository.
