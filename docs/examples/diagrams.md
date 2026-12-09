---
title: Diagrams, one of each
status: example
spec: docs/specs/010-diagrams.md
---

# Diagrams, one of each

A document to look at when changing how Margin draws diagrams ([spec 010](../specs/010-diagrams.md)). Every fenced block here marked `mermaid` should be drawn in Read and Edit and be text in Raw, except the ones under **Left as they are** at the end. The rest of markdown is in [markdown.md](markdown.md).

Things to try on any of them:

- Light and dark, and a theme from the colours button.
- Edit: click a diagram, change its source, and watch it redraw under the source.
- The button in a diagram's top right corner, which opens it by itself to zoom.
- A review: change one line of a diagram on disk and open Review.

## Flowchart

Left to right, with a group. Wider than the column of text at most reading widths, so it runs past it on both sides:

```mermaid
flowchart LR
  Client -->|request| Gateway{Token valid?}
  Gateway -->|yes| Handler[Route to handler]
  Gateway -->|no| Reject([401])
  subgraph Services
    Handler --> DB[(Database)]
  end
```

Top to bottom, with labels on the lines:

```mermaid
graph TD
  A[Open project] --> B{Has diagrams?}
  B -- yes --> C[Load the package]
  B -- no --> D[Nothing to do]
  C --> E[Draw]
```

A long one, too wide for the window. It is scaled down here, and is the one to open in the viewer:

```mermaid
flowchart LR
  Draft[Write the draft] --> Send[Send to the agent] --> Wait{Reply or edit?}
  Wait -->|reply| Thread[Answer in the thread] --> Read[Read it]
  Wait -->|edit| Disk[Change on disk] --> Reconcile[Becomes a revision] --> Author{Hook reported it?}
  Author -->|yes| AI[Marked AI] --> Review[Open Review]
  Author -->|no| External[Marked External] --> Review
  Review --> Keep[Keep] --> Done([Mark as read])
  Review --> Revert[Revert] --> Done
  Read --> Done
```

## Sequence

With an activation and a note, which is in the yellow of a question thread:

```mermaid
sequenceDiagram
  participant C as Client
  participant G as Gateway
  participant S as Token service
  C->>G: Request + token
  activate G
  G->>S: verify
  S-->>G: ok
  Note over G,S: checked once per request
  G-->>C: 200 OK
  deactivate G
```

## State

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> Review: submit
  Review --> Draft: changes
  Review --> Done: approve
  Done --> [*]
```

## Class

```mermaid
classDiagram
  class Session {
    +String id
    +Date expiresAt
    +refresh() Token
  }
  class Token
  Session --> Token : issues
```

## Entities

```mermaid
erDiagram
  USER ||--o{ SESSION : has
  USER {
    string id PK
    string email
  }
  SESSION {
    string id PK
    date expires_at
  }
```

## Gantt

Dates along the bottom read as a month and a day:

```mermaid
gantt
  title Rollout
  dateFormat YYYY-MM-DD
  section Build
  Token service :done, a1, 2026-01-05, 10d
  Dashboards :active, a2, after a1, 7d
  section Ship
  Staff :a3, after a2, 5d
  Everyone :crit, a4, after a3, 5d
```

## Told apart by colour

These use the eight colours, in their fixed order.

```mermaid
pie title Requests
  "Read" : 62
  "Write" : 28
  "Admin" : 10
  "Other" : 6
```

```mermaid
gitGraph
  commit
  branch feature
  commit
  commit
  checkout main
  commit
  merge feature
```

```mermaid
timeline
  title Rollout
  Q1 : Staff
  Q2 : Beta : Everyone
  Q3 : Remove cookies
```

```mermaid
mindmap
  root((Auth))
    Tokens
      Access
      Refresh
    Sessions
    Rollout
```

```mermaid
journey
  title Signing in
  section Start
    Open app: 5: User
    Enter password: 3: User
  section Done
    See inbox: 5: User
```

## Charts

```mermaid
quadrantChart
  title Risks
  x-axis Unlikely --> Likely
  y-axis Mild --> Severe
  Refresh storms: [0.6, 0.8]
  Clock skew: [0.2, 0.3]
```

```mermaid
xychart-beta
  title "Refresh failures"
  x-axis [Mon, Tue, Wed, Thu, Fri]
  y-axis "Count" 0 --> 50
  bar [12, 30, 22, 41, 18]
  line [12, 30, 22, 41, 18]
```

## Where a diagram can be

In a list item. It is drawn, centred on the column like any other:

- Before the diagram.

  ```mermaid
  graph LR
    In --> A[A list item] --> Out
  ```

- After it.

In a quote:

> ```mermaid
> graph LR
>   In --> Q[A quote] --> Out
> ```

With tildes for the fence, and `Mermaid` capitalised:

~~~Mermaid
graph LR
  Tildes --> Work
~~~

Two the same. The second is not drawn again, only shown again:

```mermaid
graph LR
  Same --> Diagram
```

```mermaid
graph LR
  Same --> Diagram
```

## Its own colours

Colours a diagram gives its own boxes, with `classDef` or `style`, are kept. The last box says no colour for its text, so on the dark page it gets dark text, which can be read on it:

```mermaid
graph LR
  Asked --> For[A class of its own]:::warm --> Got[Got it]
  classDef warm fill:#ffe8cc,stroke:#d9480f,color:#5c2b00
  style Got fill:#d3f9d8,stroke:#2b8a3e
```

A theme it asks for is not. This one asks for `forest` and is drawn in the window's colours like the rest:

```mermaid
%%{init: {"theme": "forest"}}%%
graph LR
  Asked --> For[For forest] --> Got[The window's colours]
```

## Links and icons

The link on the second box is drawn without its address, and nothing happens on a click. The icon in the first box is not shown:

```mermaid
flowchart LR
  A[fa:fa-user A person] --> B[A linked box]
  click B "https://example.com"
```

## One that can't be drawn

This one has an arrow to nowhere. Read shows its source and the reason. In Edit, finish the last line (`A --> B`) and it is drawn:

```mermaid
graph TD
  A -->
```

Not a kind of diagram at all:

```mermaid
this is not mermaid
```

## Left as they are

Code in another language, highlighted as code:

```js
const diagram = "not one";
```

A block with nothing in it:

```mermaid
```

A fence that shares its line with the list's marker. Drawn in place of its lines, the marker would go with it:

- ```mermaid
  graph LR
    Shares --> Line
  ```

A block with no closing fence, which takes in the rest of the file. It stays code until it is closed, which is why it comes last:

```mermaid
graph LR
  Still --> Typing
