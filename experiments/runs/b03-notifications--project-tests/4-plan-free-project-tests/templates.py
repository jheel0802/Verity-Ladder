class MissingField(KeyError):
    """Raised when a placeholder in the template has no matching key in the context."""
    pass


def render(template: str, context: dict) -> str:
    """
    Render a template string by replacing `{name}` placeholders with values from ``context``.
    Literal braces are escaped by doubling: ``{{`` and ``}}`` become ``{`` and ``}``.
    Raises:
        MissingField: if a placeholder name is not present in ``context``.
        ValueError: for malformed or unmatched braces.
    """
    try:
        return template.format(**context)
    except KeyError as exc:
        # exc.args[0] contains the missing key name
        raise MissingField(exc.args[0]) from None
    except ValueError:
        # Propagate malformed brace errors as ValueError
        raise
