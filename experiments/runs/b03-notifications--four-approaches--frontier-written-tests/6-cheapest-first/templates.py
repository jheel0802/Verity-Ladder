class MissingField(Exception):
    """Raised when a placeholder is not found in the provided context."""
    def __init__(self, name: str):
        super().__init__(f"Missing field: {name}")
        self.name = name


def render(template: str, context: dict) -> str:
    """
    Render a template string, replacing ``{name}`` placeholders with values from ``context``.
    Literal braces are escaped by doubling them: ``{{`` → ``{`` and ``}}`` → ``}``.

    Raises:
        MissingField: if a placeholder name is not present in ``context``.
        ValueError: for malformed brace sequences.
    """
    result = []
    i = 0
    length = len(template)

    while i < length:
        ch = template[i]

        # Escape sequences for literal braces
        if ch == "{":
            if i + 1 < length and template[i + 1] == "{":
                result.append("{")
                i += 2
                continue
            # start of a placeholder
            end = template.find("}", i + 1)
            if end == -1:
                raise ValueError("Unmatched '{' in template")
            placeholder = template[i + 1 : end].strip()
            if not placeholder:
                raise ValueError("Empty placeholder '{}' in template")
            if placeholder not in context:
                raise MissingField(placeholder)
            result.append(str(context[placeholder]))
            i = end + 1
            continue

        if ch == "}":
            if i + 1 < length and template[i + 1] == "}":
                result.append("}")
                i += 2
                continue
            raise ValueError("Single '}' encountered in template")

        # regular character
        result.append(ch)
        i += 1

    return "".join(result)
