#!/usr/bin/env python3
"""The team's board: the columns of the repository's GitHub Project.

Used by the start-ticket and release skills, so neither has to know the
Project's IDs. Needs `gh`, logged in with the `project` scope
(`gh auth refresh -s project`).

    python .claude/skills/board.py columns
    python .claude/skills/board.py list "Backlog"
    python .claude/skills/board.py status 57
    python .claude/skills/board.py move 57 "In progress"
    python .claude/skills/board.py sub 48 57        # make #57 a sub-issue of #48

The Project is the one linked to the repository. If several are, it is the one
named like the repository.
"""
import json
import subprocess
import sys

STATUS_FIELD = "Status"


class BoardError(Exception):
    pass


def gh(*args):
    try:
        result = subprocess.run(["gh", *args], capture_output=True, text=True)
    except FileNotFoundError:
        raise BoardError("gh is not installed (https://cli.github.com), or not on the PATH.") from None
    if result.returncode != 0:
        message = (result.stderr or result.stdout).strip()
        if "INSUFFICIENT_SCOPES" in message or "required scopes" in message:
            message = "gh has no access to Projects. Run: gh auth refresh -s project"
        raise BoardError(message)
    return result.stdout


def graphql(query, **variables):
    args = ["api", "graphql", "-f", "query=" + query]
    for name, value in variables.items():
        flag = "-F" if isinstance(value, int) else "-f"
        args += [flag, f"{name}={value}"]
    return json.loads(gh(*args))["data"]


def repository():
    """(owner, name) of the repository of the current checkout."""
    data = json.loads(gh("repo", "view", "--json", "owner,name"))
    return data["owner"]["login"], data["name"]


def issue_number(text):
    """An issue number as typed on the command line (57), checked before gh runs."""
    if not text.isdecimal():
        raise BoardError(f"Not an issue number: {text!r}.")
    return int(text)


def pick_project(projects, repo_name):
    """The repository's Project: the only one, or the one named like it."""
    open_ones = [p for p in projects if not p["closed"]]
    if len(open_ones) == 1:
        return open_ones[0]
    named = [p for p in open_ones if p["title"] == repo_name]
    if len(named) == 1:
        return named[0]
    titles = ", ".join(p["title"] for p in open_ones) or "none"
    raise BoardError(f"Can't tell which Project is the board (linked to the repository: {titles}).")


def status_options(project):
    """{column name: option id} of the Project's Status field, and the field's id."""
    for field in project["fields"]["nodes"]:
        if field and field.get("name") == STATUS_FIELD:
            return field["id"], {o["name"]: o["id"] for o in field["options"]}
    raise BoardError(f'The Project has no "{STATUS_FIELD}" field.')


def match_column(name, options):
    """The column called `name`, whatever its capitals."""
    for column in options:
        if column.lower() == name.lower():
            return column
    raise BoardError(f'No column "{name}". Columns: {", ".join(options)}.')


def load_project():
    owner, name = repository()
    data = graphql(
        """query($owner:String!,$name:String!){repository(owner:$owner,name:$name){
             projectsV2(first:20){nodes{id title closed
               fields(first:50){nodes{... on ProjectV2SingleSelectField{id name options{id name}}}}}}}}""",
        owner=owner, name=name)
    project = pick_project(data["repository"]["projectsV2"]["nodes"], name)
    return owner, name, project


def load_issue(owner, name, number, project_id):
    """The issue's node id, its item on the board (or None) and its column (or None)."""
    data = graphql(
        """query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){
             issue(number:$number){id title
               projectItems(first:20){nodes{id project{id}
                 fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}}}}""",
        owner=owner, name=name, number=number)
    issue = data["repository"]["issue"]
    if issue is None:
        raise BoardError(f"No issue #{number}.")
    for item in issue["projectItems"]["nodes"]:
        if item["project"]["id"] == project_id:
            column = (item["fieldValueByName"] or {}).get("name")
            return issue, item["id"], column
    return issue, None, None


def columns():
    _, _, project = load_project()
    _, options = status_options(project)
    return list(options)


def status(number):
    owner, name, project = load_project()
    _, _, column = load_issue(owner, name, number, project["id"])
    return column or "not on the board"


def move(number, column_name):
    owner, name, project = load_project()
    field_id, options = status_options(project)
    column = match_column(column_name, options)
    issue, item_id, current = load_issue(owner, name, number, project["id"])
    if item_id is None:
        added = graphql(
            "mutation($p:ID!,$c:ID!){addProjectV2ItemById(input:{projectId:$p,contentId:$c}){item{id}}}",
            p=project["id"], c=issue["id"])
        item_id = added["addProjectV2ItemById"]["item"]["id"]
    if current != column:
        graphql(
            """mutation($p:ID!,$i:ID!,$f:ID!,$o:String!){updateProjectV2ItemFieldValue(input:{
                 projectId:$p,itemId:$i,fieldId:$f,value:{singleSelectOptionId:$o}}){projectV2Item{id}}}""",
            p=project["id"], i=item_id, f=field_id, o=options[column])
    return f'#{number} {issue["title"]}: {current or "not on the board"} -> {column}'


def list_column(column_name):
    """The open and closed issues of one column: (number, state, assignees, title)."""
    owner, name, project = load_project()
    _, options = status_options(project)
    column = match_column(column_name, options)
    rows, cursor = [], None
    while True:
        variables = {"p": project["id"]}
        if cursor:
            variables["after"] = cursor
        data = graphql(
            """query($p:ID!,$after:String){node(id:$p){... on ProjectV2{items(first:100,after:$after){
                 pageInfo{hasNextPage endCursor}
                 nodes{fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}}
                   content{... on Issue{number title state assignees(first:5){nodes{login}}}}}}}}}""",
            **variables)
        items = data["node"]["items"]
        for item in items["nodes"]:
            content = item["content"] or {}
            if (item["fieldValueByName"] or {}).get("name") == column and "number" in content:
                people = ",".join(a["login"] for a in content["assignees"]["nodes"]) or "-"
                rows.append((content["number"], content["state"].lower(), people, content["title"]))
        if not items["pageInfo"]["hasNextPage"]:
            return sorted(rows)
        cursor = items["pageInfo"]["endCursor"]


def sub(parent, child):
    owner, name = repository()
    child_id = json.loads(gh("api", f"repos/{owner}/{name}/issues/{child}"))["id"]
    gh("api", f"repos/{owner}/{name}/issues/{parent}/sub_issues", "-F", f"sub_issue_id={child_id}")
    return f"#{child} is now a sub-issue of #{parent}"


def main(argv):
    try:
        if argv[:1] == ["columns"] and len(argv) == 1:
            print("\n".join(columns()))
        elif argv[:1] == ["list"] and len(argv) == 2:
            for number, state, people, title in list_column(argv[1]):
                print(f"#{number}\t{state}\t{people}\t{title}")
        elif argv[:1] == ["status"] and len(argv) == 2:
            print(status(issue_number(argv[1])))
        elif argv[:1] == ["move"] and len(argv) == 3:
            print(move(issue_number(argv[1]), argv[2]))
        elif argv[:1] == ["sub"] and len(argv) == 3:
            print(sub(issue_number(argv[1]), issue_number(argv[2])))
        else:
            print(__doc__.strip(), file=sys.stderr)
            return 64
    except BoardError as error:
        print(f"board: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
