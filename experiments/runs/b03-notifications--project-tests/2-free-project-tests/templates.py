class MissingField(Exception):
    """Raised when a placeholder in the template is missing from the context."""
    pass


def render(template: str, context: dict) -> str:
    """
    Render a template string using ``str.format`` semantics.

    - ``{{`` and ``}}`` are treated as literal braces.
    - Missing placeholders raise :class:`MissingField`.
    """
    try:
        return template.format(**context)
    except KeyError as exc:
        raise MissingField(str(exc))
