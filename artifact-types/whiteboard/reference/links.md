# Links to and from a board

Read this before you add a `link` card, link one element to another, or make something else (a deck, a doc, another
board) from what is on a board.

**Link back.** Anything you make from or for something on a board, even another board, keeps a link
back to the board in it, and on the board you add `{"type": "link", "x", "y", "href", "title", "kind"}`,
a card 320×56, next to that thing (for the whole board, under its title) and covering nothing. `href` is
the new artifact's address (`open-artifacts://artifact/<id>` under a host) or an `http(s)` URL; `kind` is whiteboard,
design, design-system, slides, doc, dashboard, motion or web. Each artifact gets one card, by its own
item: never a second one for an artifact that has a card. A link card is wider than a block: move things to make
room for its 320×56, never resize them. What you make with no such address (a file, another folder) gets no card:
give its path in your reply instead. If you can't write to the board, say so and give the link in your reply.

**Links on the board.** A link can point at an element of the same board: `#element=<id>`. A card
`{"type": "link", "x", "y", "href": "#element=<id>"}` (320×56, no `kind`; `title` only as a fallback) shows that
element's words and kind as they are now, and clicking it takes the view there; a picture's `href` and a text link
`[label](#element=<id>)` do the same. Use them for an index, a "see also" or a path through a large board, never for
something already in view next to it. `open-artifacts://artifact/<id>#element=<eid>` points at an element of another
board. When you remove an element, fix or remove the links to it: `open-artifacts check` warns about a link to an
element that is not on the board. Copy link to selection does not create an invitation. A board's `view_url` with `#element=<id>` opens the page at that element: give
that when you point the person at one thing on a big board.
