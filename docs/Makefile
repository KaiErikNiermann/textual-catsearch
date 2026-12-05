# The docs: Sphinx (warnings are errors), then the web demo built into the site at search-bar/,
# where docs/demo.md embeds it from the same origin.

SPHINXBUILD ?= poetry run sphinx-build
BUILDDIR    ?= _build
HTML        := $(BUILDDIR)/html
DEMO        := $(abspath $(HTML))/search-bar

.PHONY: html palette api sphinx demo serve clean

html: palette api sphinx demo

# The command palette's web component: the ninja-keys npm package (a devDependency of js/), bundled
# into one module for the page. Written into _static/vendor/, which git ignores.
palette:
	pnpm -C ../js exec esbuild node_modules/ninja-keys/dist/ninja-keys.js --bundle --format=esm --minify --legal-comments=inline --outfile="$(abspath .)/_static/vendor/ninja-keys.bundled.js"

# The TypeScript API reference: TypeDoc, as Markdown into reference/typescript/ (git ignores it),
# which reference/typescript.md lists. js/typedoc.json fails it on an export with no doc comment.
api:
	pnpm -C ../js exec typedoc

sphinx:
	$(SPHINXBUILD) -W --keep-going -b html . "$(HTML)"

# Relative asset paths (--base ./), so the demo works under the Pages project path.
demo:
	pnpm -C ../js exec vite build examples/search-bar --base ./ --outDir "$(DEMO)" --emptyOutDir

serve: html
	python3 -m http.server --directory "$(HTML)" 8000

clean:
	rm -rf "$(BUILDDIR)"
