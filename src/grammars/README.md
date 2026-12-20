# Vendored tree-sitter grammars

Prebuilt WebAssembly grammars, copied unchanged from the official npm packages. They are vendored because those packages
also carry native builds and run an install script, which this tool does not need.

| File | From | Licence | SHA-256 |
|---|---|---|---|
| `tree-sitter-python.wasm` | `tree-sitter-python@0.25.0` | MIT, see `tree-sitter-python.LICENSE` | `16108b50df4ee9a30168794252ab55e7c93bfc5765d7fa0aa3e335752c515f47` |
| `tree-sitter-java.wasm` | `tree-sitter-java@0.23.5` | MIT, see `tree-sitter-java.LICENSE` | `4fdeac4ca6ca089f06c6f7e562abcac1733cd465728cc7031ebb73c2019122c4` |
| `tree-sitter-go.wasm` | `tree-sitter-go@0.25.0` | MIT, see `tree-sitter-go.LICENSE` | `9504573f352b20be7f2f1911754d710622aedc15afff16d5ed8fb5645681aee7` |
| `tree-sitter-rust.wasm` | `tree-sitter-rust@0.24.0` | MIT, see `tree-sitter-rust.LICENSE` | `f65f354215611fd94ad34134b3427eb3d58cbb745df7b6509ba722184db73d57` |
| `tree-sitter-c.wasm` | `tree-sitter-c@0.24.1` | MIT, see `tree-sitter-c.LICENSE` | `c852c2a85ebf2beb636aa3b0ef7f7e70458684d74f6741b20dcb296885bed9f9` |
| `tree-sitter-cpp.wasm` | `tree-sitter-cpp@0.23.4` | MIT, see `tree-sitter-cpp.LICENSE` | `174eb0deb75b2ec7881bcacda9f995648d8e683956e5c2267e69ab6dc503fcbf` |
| `tree-sitter-csharp.wasm` | `tree-sitter-c-sharp@0.25.0` (there named `tree-sitter-c_sharp.wasm`) | MIT, see `tree-sitter-csharp.LICENSE` | `4be20411b807f72245e339ffafb8cfb9ffcc1e870221ed83f15bd1402c93b2b5` |
| `tree-sitter-php.wasm` | `tree-sitter-php@0.24.2` | MIT, see `tree-sitter-php.LICENSE` | `d4df6a6ff08c87c3ec4f9cbb785fe09998a0cb570e03f57d7b19b3acfb146aa7` |

To update one, run `npm pack tree-sitter-<language>@<version>`, replace the `.wasm` file and its licence, and update this table.
A test checks the files against it.
