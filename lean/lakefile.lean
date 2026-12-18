import Lake
open Lake DSL

package «GatherFormal» where
  moreLeanArgs := #["-DautoImplicit=false"]

@[default_target]
lean_lib «AbcConjecture» where
  roots := #[`AbcConjecture]
