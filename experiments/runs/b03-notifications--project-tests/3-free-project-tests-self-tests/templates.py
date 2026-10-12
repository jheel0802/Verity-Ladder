import re

class MissingField(KeyError):
    """Raised when a placeholder is missing from the context."""
    pass


_placeholder_pattern = re.compile(r"{([^{}]+)}")


def render(template: str, context: dict) -> str:
    """
    Render a template string by replacing {field} with context[field].
    Literal braces can be escaped by doubling them: {{ or }}.
    Raises MissingField if a placeholder is not present in the context.
    """
    # First, replace escaped braces with a placeholder token
    token_lbrace = "\0LBRACE\0"
    token_rbrace = "\0RBRACE\0"
    tmpl = template.replace("{{", token_lbrace).replace("}}", token_rbrace)

    def repl(match):
        key = match.group(1)
        if key not in context:
            raise MissingField(key)
        return str(context[key])

    rendered = _placeholder_pattern.sub(repl, tmpl)

    # Restore literal braces
    rendered = rendered.replace(token_lbrace, "{").replace(token_rbrace, "}")
    return rendered
