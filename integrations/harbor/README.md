# nylorun-harbor

Runs a Nylorun [agent folder](../../docs/build/agent-manifests.md) as an agent of
[Harbor](https://www.harborframework.com), on its benchmarks or on tasks of your own. The agent runs
on your machine through [`nylorun run`](../../docs/run/local.md), and its commands run in the
container Harbor made for the task.

You need Docker, Python 3.12 or later, and Node 24.

```sh
npm install -g nylorun@beta
pip install "nylorun-harbor @ git+https://github.com/nylorun/agents#subdirectory=integrations/harbor"
export ANTHROPIC_API_KEY=...

git clone https://github.com/nylorun/agents && cd agents
harbor run -p integrations/harbor/tasks \
  -a nylorun_harbor:Nylorun --ak agent=integrations/harbor/qa \
  -m anthropic/claude-sonnet-5-5
```

| Option | Default | What it is |
| --- | --- | --- |
| `--ak agent=<folder>` | A general agent with a shell and file tools | The agent folder to run |
| `--ak command=<command>` | `nylorun` | How to start the CLI, such as `npx nylorun@beta` |
| `-m <provider>/<model>` | `AGENT.md`'s model | The model. Its key comes from your environment or the folder's `.env` |

Harbor's result holds the run as a trajectory (`agent/trajectory.json`), its tokens and cost, and every
event (`agent/events.jsonl`). The agent's last message is `/logs/agent/answer.txt` in the container, so a
task's tests can grade it.

The task's container is used in place of the image and network the folder's `environment.json` names. For
a task of your own, start its `Dockerfile` from that image, as [`tasks/`](tasks) does. A task that brings
its own MCP servers or skills is refused: add them to the folder.

## The QA tasks

[`tasks/`](tasks) grades the QA agent in [`qa/`](qa), which opens a web app in a browser and says whether it works:

| Task | The right verdict |
| --- | --- |
| `qa-wrong-discount` | `fail`: the discount starts at 4, and the page says 3 |
| `qa-working-shop` | `pass`: the same shop with nothing wrong |
| `qa-broken-signup` | `fail`: joining never finishes, and only the console says why |

## Develop

```sh
pip install -e integrations/harbor pytest && pytest integrations/harbor/tests
```
