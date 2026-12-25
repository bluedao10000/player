package content

import _ "embed"

// Reviewed links between an indirect speech report and its listener.
// Match the entire paragraph, including the pronoun antecedent. Only the
// selected excerpt is carried into an otherwise empty knowledge list.
//
//go:embed heard_bindings.json
var heardBindings string
