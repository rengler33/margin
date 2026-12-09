---
title: Markdown, one of everything
status: example
owners:
  - docs
tags: [example, rendering]
# A comment in YAML. It is not a heading.
reviewed: 2026-12-09
---

# Markdown, one of everything

A document to look at when changing how Margin draws markdown. Each section has one kind of block and says what to check. Diagrams have a file of their own: [diagrams.md](diagrams.md).

The block above this heading is YAML frontmatter. It shows as YAML in every mode, and its `#` line stays a comment.

## Text

Plain text, **bold**, *italic*, ***both***, ~~struck out~~ and `inline code`. A [link to the first spec](../specs/001-v0.md), a [link to a website](https://example.com "With a title"), and a bare address: <https://example.com/a/rather/long/path>.

A backslash keeps a character from being markdown: \*not italic\*, \# not a heading, 2 \* 3 \* 4.

A line that ends with two spaces  
breaks without starting a paragraph.

A long paragraph, to see the line width and the wrapping. Margin reads a paragraph as one long line of the file and wraps it to the column, so the arrow keys in Edit go by lines as drawn, not by lines of the file. Change the reading font, the size and the line width under **Aa** and this paragraph should reflow without the document changing on disk.

## Headings

### A third-level heading

#### A fourth

##### A fifth

###### A sixth

A setext heading, underlined instead of marked
----------------------------------------------

## Lists

- A bullet
- Another, with a second paragraph under it.

  This paragraph belongs to the item above.
- A third
  - Nested once
    - Nested twice
  - Back out one

1. First
2. Second
   1. A step inside the second
   2. And another
3. Third

- [x] A task that is done
- [ ] A task that is not. In Edit, the box can be ticked, and one character of the file changes.
- [ ] A task with `code` and **bold** in it

## Quotes

> A quote.
>
> Its second paragraph, with *emphasis*.
>
> > A quote inside the quote.

## Code

Fenced, with a language. It should be highlighted:

```ts
export function shouldRefresh(token: AccessToken, now = Date.now()): boolean {
  // Refresh a little early so requests in flight don't race the expiry.
  return token.expiresAt - now < 60_000;
}
```

```rust
/// A bucket that refills at a steady rate.
pub struct Bucket {
    tokens: f64,
    per_second: f64,
}

impl Bucket {
    pub fn take(&mut self, elapsed: Duration) -> bool {
        self.tokens = (self.tokens + elapsed.as_secs_f64() * self.per_second).min(10.0);
        if self.tokens < 1.0 {
            return false;
        }
        self.tokens -= 1.0;
        true
    }
}
```

```python
def added(old: list[str], new: list[str]) -> list[int]:
    """Lines of `new` that aren't in `old`."""
    seen = set(old)
    return [i for i, line in enumerate(new) if line not in seen]
```

```json
{
  "name": "margin",
  "version": "0.6.0",
  "private": true
}
```

```sh
pnpm test && pnpm check
cargo test --workspace
```

```diff
- Tokens last an hour.
+ Tokens last fifteen minutes, and are refreshed a minute before they run out.
```

Fenced, with no language. Plain monospace:

```
┌──────────┐      ┌──────────┐
│  editor  │ ───▶ │  engine  │
└──────────┘      └──────────┘
```

One long line, to see how a block that is too wide behaves:

```ts
const csp = "default-src 'self'; img-src 'self' asset: http://asset.localhost data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src ipc: http://ipc.localhost";
```

Tildes for the fence, and backticks inside:

~~~md
```ts
let fenced = "inside a fence";
```
~~~

Indented by four spaces, which is also code:

    let a = 1;
    let b = a + 1;

## Tables

Two short columns and a long one. The short ones stay on one line:

| Family | Colour | Where it is used |
|--------|--------|------------------|
| You | Blue | Your own edits and comments, wherever an author is shown beside a change |
| AI | Purple | Edits an agent reported through its hook, and nothing else |
| External | Grey | Any change on disk that came with no signal about who made it |

Aligned left, centre and right, with markdown in the cells:

| Risk | Likelihood | Cost |
|:-----|:----------:|-----:|
| Refresh storms after deploy | Medium | 1,200 |
| Clock skew on mobile | Low | 80 |
| **Total** | | **1,280** |

Narrow:

| a | b |
|---|---|
| 1 | 2 |

Wide. The notes wrap first, and in a narrow window it scrolls sideways:

| Region | Jan | Feb | Mar | Apr | May | Jun | Jul | Aug | Sep | Oct | Nov | Dec | Notes |
|--------|----:|----:|----:|----:|----:|----:|----:|----:|----:|----:|----:|----:|-------|
| North | 120 | 132 | 101 | 134 | 190 | 230 | 210 | 182 | 191 | 234 | 290 | 330 | Made-up numbers, to fill a wide table |
| South | 220 | 182 | 191 | 234 | 290 | 330 | 310 | 123 | 442 | 321 | 90 | 149 | |
| West | 150 | 232 | 201 | 154 | 190 | 330 | 410 | 320 | 332 | 301 | 334 | 390 | The longest row of notes, to see what the last column does |

Cells with `code`, a [link](../decisions.md), an escaped \| pipe, and an empty one:

| Setting | Value | Meaning |
|---------|-------|---------|
| `vim` | `true` | Vim keys in Edit and Raw |
| `theme` | | Missing reads as the default |
| `a \| b` | `x` | A pipe inside a cell |

## Images

An image inside the project:

![Margin's main window](../images/main-window.png)

One that isn't there. It stays as text:

![Nothing here](../images/no-such-file.png)

## Footnotes

A claim that wants a source.[^source] A second one, with a longer note.[^longer]

[^source]: The note for the first.
[^longer]: The note for the second, which runs long enough to wrap, so the indentation of a note's second line can be checked against its first.

## Rules and HTML

Three ways to write a rule:

---

***

___

HTML is shown as it is written, comments included. None of it is run:

<!-- A comment. -->

<details>
<summary>An HTML block</summary>
With a line inside it.
</details>

Some <kbd>inline</kbd> HTML in a sentence.

## Saving

An edit to this file changes the characters edited and nothing else. To check, change a word in Edit and look at `git diff`.
