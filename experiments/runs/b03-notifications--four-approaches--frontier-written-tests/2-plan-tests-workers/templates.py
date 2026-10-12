from typing import Any, Mapping

class MissingField(KeyError):
    """Raised when a placeholder name is missing from the context."""
    pass

class _Context(dict):
    def __missing__(self, key: str) -> Any:  # pragma: no cover
        raise MissingField(key)

def render(template: str, context: Mapping[str, Any]) -> str:
    """
    Render a template replacing ``{name}`` with ``str(context[name])``.
    Unknown names raise :class:`MissingField`.
    ``{{`` and ``}}`` are escaped to literal braces.
    """
    # Convert all values to string to match the required behaviour.
    str_context = {k: str(v) for k, v in context.items()}
    try:
        return template.format_map(_Context(str_context))
    except MissingField:
        raise
    except KeyError as exc:  # Fallback, should not happen because of _Context
        raise MissingField(exc.args[0])
