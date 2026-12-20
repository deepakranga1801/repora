# Vendored tree-sitter grammars

Prebuilt WebAssembly grammars, copied unchanged from the official npm packages. They are vendored because those packages
also carry native builds and run an install script, which this tool does not need.

| File | From | Licence | SHA-256 |
|---|---|---|---|
| `tree-sitter-python.wasm` | `tree-sitter-python@0.25.0` | MIT, see `tree-sitter-python.LICENSE` | `16108b50df4ee9a30168794252ab55e7c93bfc5765d7fa0aa3e335752c515f47` |
| `tree-sitter-java.wasm` | `tree-sitter-java@0.23.5` | MIT, see `tree-sitter-java.LICENSE` | `4fdeac4ca6ca089f06c6f7e562abcac1733cd465728cc7031ebb73c2019122c4` |
| `tree-sitter-go.wasm` | `tree-sitter-go@0.25.0` | MIT, see `tree-sitter-go.LICENSE` | `9504573f352b20be7f2f1911754d710622aedc15afff16d5ed8fb5645681aee7` |

To update one, run `npm pack tree-sitter-<language>@<version>`, replace the `.wasm` file and its licence, and update this table.
A test checks the files against it.
