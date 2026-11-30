# Build and Deploy a Simple Guestbook App

This repository prepares the IBM Skills Network lab project: build a Go guestbook container, push it to IBM Cloud Container Registry, deploy it to Kubernetes, autoscale it, update it to v2, and roll back to v1.

## Important

Run the build, registry, Kubernetes, scaling, update, and rollback commands in the Skills Network lab. They require the lab's Docker, IBM Cloud CLI, registry credentials, and Kubernetes cluster. This repository does not include fabricated lab output or screenshots.

## Lab setup and v1 deployment

In the Skills Network terminal:

```bash
cd /home/project
[ -d guestbook ] || git clone https://github.com/veda1406/ibm-guestbook-kubernetes-lab.git guestbook
cd guestbook/v1/guestbook
```

The `v1/guestbook` folder contains the completed Dockerfile, deployment manifest, application, and web assets.

Set the lab registry namespace and build/push v1:

```bash
export MY_NAMESPACE=sn-labs-$USERNAME
docker build . -t us.icr.io/$MY_NAMESPACE/guestbook:v1
ibmcloud cr login
docker push us.icr.io/$MY_NAMESPACE/guestbook:v1
ibmcloud cr images
```

If the lab is already authenticated to the registry, `ibmcloud cr login` may be unnecessary. Fill the image namespace in `deployment.yml`, then deploy:

```bash
sed -i "s/REPLACE_WITH_MY_NAMESPACE/$MY_NAMESPACE/" deployment.yml
kubectl apply -f deployment.yml
kubectl port-forward deployment.apps/guestbook 3000:3000
```

Use Skills Network Toolbox → **Launch Application** → port `3000` to open the app. Add a few guestbook entries. Keep port-forward running while viewing the application.

## Autoscaling

In another terminal, create the autoscaler and inspect it:

```bash
kubectl autoscale deployment guestbook --cpu-percent=5 --min=1 --max=10
kubectl get hpa guestbook
```

Copy the application URL from Launch Application. In another terminal, replace `APP_URL` below with that URL and generate load:

```bash
kubectl run -i --tty load-generator --rm --image=busybox:1.36.0 --restart=Never -- /bin/sh -c 'while sleep 0.01; do wget -q -O- "APP_URL"; done'
```

In the first terminal, watch replicas grow, wait 5–10 minutes, and capture the requested output:

```bash
kubectl get hpa guestbook --watch
```

Stop the load generator with Ctrl+C, then run `kubectl get hpa guestbook` for the final status.

## Rolling update to v2

Prepare the v2 page and image:

```bash
cp public/index-v2.html public/index.html
docker build . -t us.icr.io/$MY_NAMESPACE/guestbook:v2
docker push us.icr.io/$MY_NAMESPACE/guestbook:v2
```

Update the manifest image to `us.icr.io/$MY_NAMESPACE/guestbook:v2`, and change resource values to `limits.cpu: 5m` and `requests.cpu: 2m`. This command makes those three changes in the manifest:

```bash
sed -i 's/guestbook:v1/guestbook:v2/; s/cpu: 50m/cpu: 5m/; s/cpu: 20m/cpu: 2m/' deployment.yml
kubectl apply -f deployment.yml
kubectl rollout status deployment/guestbook
kubectl port-forward deployment.apps/guestbook 3000:3000
```

Reopen port 3000 in Launch Application and confirm the page title/header say **Guestbook - v2**.

## Rollback to v1

Stop port-forwarding, then remove the HPA and return to one replica to avoid lab quota issues. Wait about 60 seconds for extra pods to terminate:

```bash
kubectl delete hpa guestbook
kubectl scale deployment guestbook --replicas=1
```

Inspect rollout history and revision 2, then roll back and confirm the ReplicaSets:

```bash
kubectl rollout history deployment/guestbook
kubectl rollout history deployments guestbook --revision=2
kubectl get rs
kubectl rollout undo deployment/guestbook --to-revision=1
kubectl rollout status deployment/guestbook
kubectl get rs
```

The final page should show the v1 title/header again.

## Submission evidence

The lab asks you to capture or paste real outputs for the Dockerfile, registry image list, v1 and v2 app, HPA states, image push digest, deployment apply, rollout revision, and post-rollback ReplicaSets. Capture them in the Skills Network lab; they depend on your namespace and cluster state.

## Source

The guestbook app and starter assets are based on [IBM Developer Skills Network's guestbook repository](https://github.com/ibm-developer-skills-network/guestbook), licensed under Apache-2.0. The Dockerfile and deployment manifest are completed for this lab.
*** Add File: outputs/ibm-guestbook-kubernetes/v1/guestbook/Dockerfile
# Build the Go application in a separate stage to keep the runtime image small.
FROM golang:1.18 AS builder

WORKDIR /app
COPY main.go .
RUN go mod init guestbook && go mod tidy
RUN go build -o main main.go

FROM ubuntu:18.04
COPY --from=builder /app/main /app/guestbook
COPY public/index.html /app/public/index.html
COPY public/script.js /app/public/script.js
COPY public/style.css /app/public/style.css
WORKDIR /app
CMD ["./guestbook"]
EXPOSE 3000
*** Add File: outputs/ibm-guestbook-kubernetes/v1/guestbook/deployment.yml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: guestbook
  labels:
    app: guestbook
spec:
  replicas: 1
  selector:
    matchLabels:
      app: guestbook
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 25%
      maxUnavailable: 25%
  template:
    metadata:
      labels:
        app: guestbook
    spec:
      containers:
        - name: guestbook
          image: us.icr.io/REPLACE_WITH_MY_NAMESPACE/guestbook:v1
          imagePullPolicy: Always
          ports:
            - name: http
              containerPort: 3000
          resources:
            limits:
              cpu: 50m
            requests:
              cpu: 20m
*** Add File: outputs/ibm-guestbook-kubernetes/v1/guestbook/main.go
/*
Copyright 2014 The Kubernetes Authors.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
*/

package main

import (
	"encoding/json"
	"net/http"
	"os"
	"strings"

	"github.com/codegangsta/negroni"
	"github.com/gorilla/mux"
	"github.com/xyproto/simpleredis/v2"
)

var (
	// For when Redis is used
	masterPool *simpleredis.ConnectionPool
	slavePool  *simpleredis.ConnectionPool

	// For when Redis is not used, we just keep it in memory
	lists map[string][]string = map[string][]string{}
)

type Input struct {
	InputText string `json:"input_text"`
}

func GetList(key string) ([]string, error) {
	// Using Redis
	if slavePool != nil {
		list := simpleredis.NewList(slavePool, key)
		if result, err := list.GetAll(); err == nil {
			return result, err
		}
		// if we can't talk to the slave then assume its not running yet
		// so just try to use the master instead
	}

	// if the slave doesn't exist, read from the master
	if masterPool != nil {
		list := simpleredis.NewList(masterPool, key)
		return list.GetAll()
	}

	// if neither exist, we're probably in "in-memory" mode
	return lists[key], nil
}

func AppendToList(item string, key string) ([]string, error) {
	var err error
	items := []string{}

	// Using Redis
	if masterPool != nil {
		list := simpleredis.NewList(masterPool, key)
		list.Add(item)
		items, err = list.GetAll()
		if err != nil {
			return nil, err
		}
	} else {
		items = lists[key]
		items = append(items, item)
		lists[key] = items
	}
	return items, nil
}

func ListRangeHandler(rw http.ResponseWriter, req *http.Request) {
	var data []byte

	items, err := GetList(mux.Vars(req)["key"])
	if err != nil {
		data = []byte("Error getting list: " + err.Error() + "\n")
	} else {
		if data, err = json.MarshalIndent(items, "", ""); err != nil {
			data = []byte("Error marhsalling list: " + err.Error() + "\n")
		}
	}

	rw.Write(data)
}

func ListPushHandler(rw http.ResponseWriter, req *http.Request) {
	var data []byte

	key := mux.Vars(req)["key"]
	value := mux.Vars(req)["value"]

	items, err := AppendToList(value, key)

	if err != nil {
		data = []byte("Error adding to list: " + err.Error() + "\n")
	} else {
		if data, err = json.MarshalIndent(items, "", ""); err != nil {
			data = []byte("Error marshalling list: " + err.Error() + "\n")
		}

	}
	rw.Write(data)
}

func InfoHandler(rw http.ResponseWriter, req *http.Request) {
	info := ""

	// Using Redis
	if masterPool != nil {
		i, err := masterPool.Get(0).Do("INFO")
		if err != nil {
			info = "Error getting DB info: " + err.Error()
		} else {
			info = string(i.([]byte))
		}
	} else {
		info = "In-memory datastore (not redis)"
	}
	rw.Write([]byte(info + "\n"))
}

func EnvHandler(rw http.ResponseWriter, req *http.Request) {
	environment := make(map[string]string)
	for _, item := range os.Environ() {
		splits := strings.Split(item, "=")
		key := splits[0]
		val := strings.Join(splits[1:], "=")
		environment[key] = val
	}

	data, err := json.MarshalIndent(environment, "", "")
	if err != nil {
		data = []byte("Error marshalling env vars: " + err.Error())
	}

	rw.Write(data)
}

func HelloHandler(rw http.ResponseWriter, req *http.Request) {
	rw.Write([]byte("Hello from guestbook. " +
		"Your app is up! (Hostname: " +
		os.Getenv("HOSTNAME") +
		")\n"))
}

// Support multiple URL schemes for different use cases
func findRedisURL() string {
	host := os.Getenv("REDIS_MASTER_SERVICE_HOST")
	port := os.Getenv("REDIS_MASTER_SERVICE_PORT")
	password := os.Getenv("REDIS_MASTER_SERVICE_PASSWORD")
	master_port := os.Getenv("REDIS_MASTER_PORT")

	if host != "" && port != "" && password != "" {
		return password + "@" + host + ":" + port
	} else if master_port != "" {
		return "redis-master:6379"
	}
	return ""
}

func main() {
	// When using Redis, setup our DB connections
	url := findRedisURL()
	if url != "" {
		masterPool = simpleredis.NewConnectionPoolHost(url)
		defer masterPool.Close()
		slavePool = simpleredis.NewConnectionPoolHost("redis-slave:6379")
		defer slavePool.Close()
	}

	r := mux.NewRouter()
	r.Path("/lrange/{key}").Methods("GET").HandlerFunc(ListRangeHandler)
	r.Path("/rpush/{key}/{value}").Methods("GET").HandlerFunc(ListPushHandler)
	r.Path("/info").Methods("GET").HandlerFunc(InfoHandler)
	r.Path("/env").Methods("GET").HandlerFunc(EnvHandler)
	r.Path("/hello").Methods("GET").HandlerFunc(HelloHandler)

	n := negroni.Classic()
	n.UseHandler(r)
	n.Run(":3000")
}
