"""Template rendering helpers for notifications."""

from collections.abc import Mapping


class MissingField(KeyError):
    """Raised when a template references a field not present in its context."""


def render(template: str, context: Mapping[str, object]) -> str:
    """Render ``{name}`` placeholders using values from ``context``.

    Double braces are rendered as literal braces: ``{{`` becomes ``{`` and
    ``}}`` becomes ``}``.
    """
    pieces: list[str] = []
    index = 0

    while index < len(template):
        character = template[index]

        if character == "{":
            if index + 1 < len(template) and template[index + 1] == "{":
                pieces.append("{")
                index += 2
                continue

            end = template.find("}", index + 1)
            if end == -1:
                raise ValueError("unmatched '{' in template")

            field_name = template[index + 1 : end]
            if field_name not in context:
                raise MissingField(field_name)

            pieces.append(str(context[field_name]))
            index = end + 1
            continue

        if character == "}":
            if index + 1 < len(template) and template[index + 1] == "}":
                pieces.append("}")
                index += 2
                continue

            raise ValueError("unmatched '}' in template")

        pieces.append(character)
        index += 1

    return "".join(pieces)
