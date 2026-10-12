import re

class MissingField(KeyError):
    """Raised when a placeholder is missing from the context."""
    pass


_placeholder_re = re.compile(r'(?<!{){([^{}]+)}(?!})')


def render(template: str, context: dict) -> str:
    # Escape double braces
    esc_lbrace = "\0L"
    esc_rbrace = "\0R"
    tmpl = template.replace("{{", esc_lbrace).replace("}}", esc_rbrace)

    def replace(match):
        key = match.group(1)
        if key not in context:
            raise MissingField(key)
        return str(context[key])

    result = _placeholder_re.sub(replace, tmpl)
    # Restore escaped braces
    result = result.replace(esc_lbrace, "{").replace(esc_rbrace, "}")
    return result
