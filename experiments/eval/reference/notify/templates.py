import re
class MissingField(KeyError):
    pass
_TOKEN = re.compile(r"\{\{|\}\}|\{(\w+)\}")
def render(template, context):
    def sub(m):
        if m.group(0) == "{{": return "{"
        if m.group(0) == "}}": return "}"
        name = m.group(1)
        if name not in context: raise MissingField(name)
        return str(context[name])
    return _TOKEN.sub(sub, template)
