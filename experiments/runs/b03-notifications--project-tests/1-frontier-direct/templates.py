"""Template rendering utilities for notifications."""


class MissingField(KeyError):
    """Raised when a template refers to a field absent from its context."""


def render(template, context):
    """Render named placeholders in *template* using *context*.

    Double braces produce literal braces.
    """
    pieces = []
    index = 0

    while index < len(template):
        character = template[index]

        if character == "{":
            if index + 1 < len(template) and template[index + 1] == "{":
                pieces.append("{")
                index += 2
                continue

            closing = template.find("}", index + 1)
            if closing == -1:
                pieces.append("{")
                index += 1
                continue

            field = template[index + 1 : closing]
            try:
                value = context[field]
            except KeyError as error:
                raise MissingField(field) from error

            pieces.append(str(value))
            index = closing + 1
            continue

        if character == "}" and index + 1 < len(template) and template[index + 1] == "}":
            pieces.append("}")
            index += 2
            continue

        pieces.append(character)
        index += 1

    return "".join(pieces)
