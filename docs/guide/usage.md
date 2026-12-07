# The query language

The query syntax, the kinds of field a schema is made of, dynamic fields, and using all of it without a terminal. Nothing here involves a UI: the premade widgets are in the [UI section](../ui/index.md). Names are the Python package's; the TypeScript port uses the same names in camelCase, with options as objects (`TextField("author", get, aliases=("by",))` is `textField({ name: "author", get, aliases: ["by"] })`).

```{include} ../../README.md
:start-after: includes from here to the end marker) -->
:end-before: <!-- docs:guide:end -->
:relative-docs: docs/
```
