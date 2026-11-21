# TOSSI SMO deploy agent

Deploys the O-RAN SC SMO (`it/dep`, `smo-install`) on a Kubernetes cluster and keeps it honest. No LLM: the steps, the
prerequisites and the scripts are fixed, so the same input always does the same thing. The NMS's TOSSI SMO pages talk to
it through the NMS backend (`/api/smo/*`, `TOSSI_SMO_URL` + `TOSSI_SMO_TOKEN`).

## What one click does

1. **Check** the prerequisites of smo-install's README against the cluster (`preflight.py`). A blocker stops here and says
   what to change; what the install scripts set up themselves (Helm, its plugins, git, make, yq, jq) is only noted.
2. **Fetch** `it/dep`, branch `n-release`, pinned to one commit.
3. **Prerequisites**: `layer-0/0-setup-helm3.sh`.
4. **Install**: `layer-2/2-install-oran.sh <flavour>` (the **Full SMO** is smo-install's default flavour; a choice of
   components becomes a flavour folder of its own, `components.py`). The install runs **to its end** whatever the pods do and
   whatever its exit code says (its own `kubectl wait`s time out on a slow image pull).
5. **Judge**: only now does the clock start. The pods get 10 minutes to come out of any error state (a Job pod that failed
   but has a retry, or a success, is not a fault). Pods that are only starting get up to an hour.
6. **Heal** (the first deploy only): if pods are still in error after those 10 minutes, the failed pods' events and logs are
   written to the job log, the SMO is cleaned up (the uninstall scripts) and installed again, once. A failure no reinstall can
   fix (an image that does not exist in the registry) is not retried: the agent says so and goes straight to the verdict.
7. **Verdict**: all pods up is `healthy`. Most of them up (80%, `TOSSI_SMO_PARTIAL_PCT`) is **`partial`: up with problems**:
   the dashboard shows what is up (with links to open it) and what is not, in words, and the operator chooses *Keep it as it
   is* (`POST /api/smo/accept`) or *Reinstall* (a data-wiping clean-up, then a new deploy; asks first). Little of it up is
   `failing`, with the reason.
8. **Watch**: after that the agent only watches (`healthy` / `degraded`); a later fault never wipes the data, and a pod that
   comes up again clears the state by itself.

## Clean-up on a shared cluster

`uninstall-all.sh` ends with `kubectl delete pv --all` (every PersistentVolume of the cluster) and
`rm -rf /dockerdata-nfs/* /dockerdata/*`. On a cluster that runs other things (TossiCore, the NMS) the agent runs the same
five uninstall scripts and deletes only the SMO's own volumes (storage class `smo-storage`, the SMO's namespaces,
`nonrtric-pv*`); OpenEBS is removed only if the SMO installed it. `TOSSI_SMO_DEDICATED_CLUSTER=1` runs
`uninstall-all.sh` as it is.

## The Policy Management Service (PMS) configuration, and the Near-RT RICs

The PMS of the n-release chart (2.11.0) is broken for its configuration, and the agent repairs it on every install (`pms.py`):
`application.yml` says `app.filepath: /opt/app/policy-agent/data/application_configuration.json`, a file that does not exist, while
the chart copies its RIC list to `/var/policy-management-service/application_configuration.json` on the PMS volume. The PMS therefore
ran **with no RIC at all** and said nothing (a missing file looks unchanged to its refresh task).

The last step of a successful deploy, **Configure PMS**, and then the watch (at most once a minute, healthy or degraded SMO only):
1. keeps the chart's own RIC list (the data ConfigMap `policymanagementservice-data-configmap`, simulators included) as the base, in
   the agent's state and in the ConfigMap under a second key;
2. adds the Near-RT RICs the **RIC agent** reports as available (`GET <TOSSI_SMO_RIC_URL>/api/ric/registration`, bearer token):
   `{"name", "baseUrl", "managedElementIds": [], "customAdapterClass": "...A1MediatorAdapterI$Factory"}`, **no `controller`** (a RIC
   reached directly over A1 must have none; the standard A1-P v2 client cannot read the ric-plt A1 Mediator's `create_schema`, the
   adapter class can). `baseUrl` is the RIC's in-cluster A1 URL when its `cluster_uid` is this cluster's (`kube-system` namespace uid),
   else its external URL. A RIC that is no longer reported, or not available, is removed again;
3. writes the result into the data ConfigMap and into the file on the PMS pod, points `application.yml` at that file, and restarts the
   PMS pod **once, and only when `application.yml` changed**. Later RIC changes are a rewrite of the file; the PMS re-reads it within a
   minute. The PMS volume (its policies) is never touched.

Rules: only an SMO this agent installed; only the entries the agent added (`pms_managed` in its state) are ever changed or removed, a
chart entry of the same name is never edited; a RIC agent that is down or a PMS that cannot be written to is said (state `pms`, the job
log) and never makes a healthy SMO failing; a second run changes nothing and restarts nothing. With `TOSSI_SMO_RIC_URL` unset only the
structural fix runs. A choice without the PMS component is left alone.

`GET /api/smo/pms` shows what was made and the RICs as the PMS reports them (its REST API through its NodePort);
`POST /api/smo/pms/sync` (admin) is "sync now" as a job (the file is written again, never a restart).

## Run

    sudo ./start.sh                     # as a systemd service (root, token made once); only starts the agent
    # or by hand: TOSSI_SMO_DEPLOY_TOKEN=<secret> python3 -m smo_agent   # http://127.0.0.1:8097/api/smo/...
    python3 -m unittest discover -s tests -t .                       # no cluster needed: a fake kubectl, helm and sudo

`tossi-smo-deploy.service.example` is the systemd unit. Settings (environment, all optional):

| Variable | Default |
|---|---|
| `TOSSI_SMO_AGENT_ADDR` | `127.0.0.1:8097` |
| `TOSSI_SMO_DEPLOY_TOKEN` | required |
| `TOSSI_SMO_VAR` | `/var/lib/tossi/smo-agent` |
| `TOSSI_SMO_DEP_DIR` | `/opt/tossi/smo-agent/it-dep` |
| `TOSSI_SMO_REF`, `TOSSI_SMO_SHA` | `n-release`, the pinned commit |
| `TOSSI_SMO_CYCLES` | `2` |
| `TOSSI_SMO_FAIL_GRACE_S` | `600` (an error state is given this long to clear) |
| `TOSSI_SMO_CONVERGE_S` | `3600` (every pod up within this, per attempt) |
| `TOSSI_SMO_DEDICATED_CLUSTER` | unset |
| `TOSSI_SMO_IS_RAN` | unset (`1`: this server is a RAN server, the SMO is never deployed on it) |
| `TOSSI_SMO_RIC_URL`, `TOSSI_SMO_RIC_TOKEN` | unset (no RIC agent asked), e.g. `http://127.0.0.1:8102` and its token |
| `TOSSI_SMO_PMS_WAIT_S` | `300` (the PMS pod gets this long to be ready after its one restart) |

| `TOSSI_SMO_MASTER_URL`, `TOSSI_SMO_MASTER_TOKEN` | unset (the TossiAN master that lists the servers; the installer sets both) |
| `TOSSI_SMO_SSH_DIR` | `/var/lib/tossi-an/ssh` (the agents' SSH key, `id_ed25519`, and `known_hosts`) |

## Which server

The SMO can go on **this server** or on **another server the TOSSI agents reach over SSH** (added once on the NMS Servers page), the
way the core's deploy agent does it: the list comes from the TossiAN master, and the agents' own key reaches them. Nothing has to be
installed on that server first: the agent clones `it/dep` there, installs what is missing and, on a server with no Kubernetes, installs
it. Without a master (a lab), the servers are those in `servers.json` in the state folder:
`{"servers": [{"name": "edge1", "address": "192.168.1.130", "user": "root", "port": 22}]}`. A user other than root needs passwordless sudo.

- Every command runs **on the chosen server** (`kubectl`, `helm`, the `it/dep` scripts, writing the flavour), over SSH, as a script in a
  private file that is removed when it ends: a command that reads stdin cannot swallow the rest, and a password never shows in `ps`.
  The cluster's admin kubeconfig is found on the server itself (kubeadm, this agent's own install, RKE2, K3s).
- Each server has **its own state** (`targets/<name>/state.json`; this server keeps `state.json`), its own jobs and its own watcher. One
  job runs at a time, whichever server it is for.
- `GET /api/smo/servers` is a **read-only look** at each server before one is chosen: `empty` (no Kubernetes: recommended, a dedicated
  server), `cluster` (nothing else on it: recommended), `shared` (it runs other things: allowed, checked), `has-smo` (an SMO that is not
  this agent's: never taken over), `has-parts` (Kubernetes parts and no cluster: the install script would remove them, so it never
  runs), `no-sudo`, `unreachable`, or `ours`. Every call takes `target` (query or body), else the selected server (`POST /targets`).

**A cluster that already runs other things.** The deploy checks it first, and changes nothing if a check fails: cluster-admin rights,
no node under pressure, DNS running, at least 80 free pod slots (the SMO is about 70 pods), none of the SMO's 14 fixed NodePorts held
by another service, no Strimzi or MariaDB operator, CRD or storage class `smo-storage` of someone else's, the registries its images
come from, beside CPU, memory, disk and Kubernetes' version. The report says what the SMO would add and what it leaves alone.

## Never on a RAN server

The SMO may share a server with the Near-RT RIC. It **never** shares one with the RAN, and there is no override. Every check and every
deploy runs a read-only look first (`preflight.py`, the check **No RAN on this server**), before anything is changed, and a RAN server
blocks the deploy. The signals (each is said in the report; any one is enough):

1. the RAN deploy agent is installed on the server (`systemctl cat tossi-ran-deploy.service`);
2. RAN software is in the cluster: a Helm release of a RAN chart (`tossi-ran*`, `oai-nrue-rfsim`, `srsue-zmq`, `isac-node`,
   `leo-tracker`, `tossi-ptp`), the namespace `tossi-o1`, the Deployments `ran-agents`/`ran-live` in `tossi-nms`, or `cu-agent`/`du-agent`
   in `tossi-an`;
3. a gNB process runs on the server (`ps -eo comm | grep -qx gnb`, an exact name);
4. the operator declared it: `TOSSI_SMO_IS_RAN=1` (default off).

What is **not** a signal, because the SMO's and the RIC's own server has it too: `tossi-o1-agent.service`, `netopeer2-server`, the
RIC's and the SMO's namespaces, the core's deploy agent and the TossiAN master. A probe that cannot run (no `systemctl`, `helm`,
`ps`) is no signal. An SMO this agent installed itself gets a **warning** if a RAN signal appears later: it is never removed because of
it. The same rule must be carried to the `smo-remote-targets` branch when it is merged (there it is a check of every target server).

## Before you run it on a cluster

This agent is meant for anyone to try, so it is cautious by default.

**It will**
- read the cluster (`kubectl get`), run the install scripts of `it/dep` at the pinned commit, and watch the pods;
- install Helm 3.12.3, git, make, yq, jq and the Helm plugins when missing, through the scripts themselves (they use
  `sudo` and download from GitHub and get.helm.sh without checking a signature: that is how `it/dep` does it);
- install OpenEBS and the storage class `smo-storage`, the Strimzi and MariaDB operators, and the namespaces `onap`,
  `nonrtric`, `smo`, `strimzi-system` and `mariadb-operator`.

**It will never**
- adopt, clean up or remove an SMO it did not install: if any of those namespaces already exist, the deploy stops and says
  so. Only what this agent installed (`installed` in its state) can be reinstalled or stopped;
- run `uninstall-all.sh` unless you set `TOSSI_SMO_DEDICATED_CLUSTER=1` (it deletes every PersistentVolume and the
  namespaces `network` and `tests`); the default clean-up removes only what `2-install-oran.sh` made;
- touch `/dockerdata*` on a server that is not a node of the cluster;
- heal an SMO after its first success: a later fault is only shown (Degraded), and a Reinstall asks first.

**Kubernetes.** With no cluster, a deploy that is asked to (`install_kubernetes`) installs one with it/dep's own
`tools/setup_k8s/scripts/setup_k8s.sh` (Kubernetes 1.32.8, containerd, Calico; pod network 10.244.0.0/16). That changes the
server: swap is turned off for good, `/etc/fstab` and `sysctl` are edited, packages are installed. The script asks "remove
any existing cluster?" and, answered yes, purges kubeadm, kubelet, kubectl and containerd, so the agent answers it only on a
server that has none of them (nor `docker`, `/etc/kubernetes`, `/var/lib/etcd` ...), and only as root. The agent never removes
Kubernetes afterwards, only the SMO. A host firewall (ufw) that drops routed traffic stops the deploy with the command to fix
it: the agent never changes your firewall.

**It needs** a Kubernetes 1.30+ cluster (or the install above) with about 64 GB memory, 20 vCPU and 100 GB disk to spare, passwordless sudo for
the user it runs as, and Ubuntu on x86_64 (the scripts use `apt-get` and amd64 downloads; other systems are warned about, not
blocked). It reaches only: gerrit.o-ran-sc.org, nexus3.o-ran-sc.org, strimzi.io, github.com, get.helm.sh, openebs.github.io,
helm.mariadb.com and the NMS that calls it. It sends nothing anywhere.

**Not yet proven:** the tests use a fake `kubectl`, `helm` and `sudo`. The agent has not been run against a real SMO
install, and `it/dep`'s `n-release` charts come from Nexus' release repository, whose newest charts are dated February
2026. Treat a first run as a test, on a cluster you can lose.
