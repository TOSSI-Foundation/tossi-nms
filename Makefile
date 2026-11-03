BUILD_FOLDER := build
ARTIFACT_FOLDER := artifacts

FRONTEND_DIR := frontend
BACKEND_DIR := backend
BACKEND_FILES := $(shell find $(BACKEND_DIR) -regex ".*\.go" 2> /dev/null)
BACKEND_ARTIFACT_NAME := webconsole

NMS_FILES := $(shell find $(FRONTEND_DIR)/app $(FRONTEND_DIR)/components $(FRONTEND_DIR)/images $(FRONTEND_DIR)/utils -type f) $(FRONTEND_DIR)/package.json $(FRONTEND_DIR)/package-lock.json
NMS_ARTIFACT_NAME := nms-static

ROCK_ARTIFACT_NAME := tossi-nms.rock

$(shell   mkdir -p $(BUILD_FOLDER))
$(shell   mkdir -p $(ARTIFACT_FOLDER))

webconsole: $(ARTIFACT_FOLDER)/$(BACKEND_ARTIFACT_NAME)
	@echo "Built TOSSI NMS binary with frontend"

rock: $(ARTIFACT_FOLDER)/$(ROCK_ARTIFACT_NAME)
	@echo "Built TOSSI NMS rock"

deploy: rockcraft.yaml
	@if [ "$$(lxc list 2> /dev/null | grep nms > /dev/null; echo $$?)" = 1 ]; then \
		echo "creating new NMS VM instance in LXD"; \
		lxc launch ubuntu:24.04 --vm nms; \
	fi
	@echo "waiting for the VM to start"
	@while [ "$$(lxc info nms 2> /dev/null | grep Processes | grep "\-1" > /dev/null; echo $$?)" = 0 ]; do sleep 2; done
	@echo "waiting for the vm to work"
	sleep 10
	lxc exec nms -- snap install docker --classic
	lxc exec nms -- snap install rockcraft --classic
	lxc exec nms -- docker pull mongo:noble
	@if [ "$$(lxc exec nms -- docker ps 2> /dev/null | grep mongodb > /dev/null; echo $$?)" = 1 ]; then \
		echo "creating and running MongoDB as a replica set in Docker"; \
		lxc exec nms -- docker run -d \
			--name mongodb \
			--network host \
			-e MONGO_REPLICA_SET_NAME=rs0 \
			mongo:noble --replSet rs0; \
		sleep 10; \
		echo "Initializing replica set"; \
		lxc exec nms -- docker exec mongodb mongosh --eval 'rs.initiate({_id: "rs0", members: [{_id: 0, host: "127.0.0.1:27017"}]})'; \
	fi

	lxc file push $(ARTIFACT_FOLDER)/$(ROCK_ARTIFACT_NAME) nms/root/$(ROCK_ARTIFACT_NAME)
	lxc file push examples/config/webuicfg.yaml nms/root/
	@if [ "$$(lxc exec nms -- docker ps 2> /dev/null | grep nms > /dev/null; echo $$?)" = 0 ]; then \
		echo "removing old nms container"; \
		lxc exec nms -- docker stop nms; \
		lxc exec nms -- docker rm nms; \
	fi

	lxc exec nms -- rockcraft.skopeo --insecure-policy copy oci-archive:$(ROCK_ARTIFACT_NAME) docker-daemon:nms:latest
	lxc exec nms -- docker run -d \
		--name nms \
		-e WEBUI_ENDPOINT=$$(lxc info nms | grep enp5s0 -A 15 | grep inet: | grep -oE '([0-9]{1,3}\.){3}[0-9]{1,3}'):5000 \
		-v /root/webuicfg.yaml:/config/webuicfg.yaml \
		--network host \
		nms:latest --verbose
	@echo "You can access NMS at $$(lxc info nms | grep enp5s0 -A 15 | grep inet: | grep -oE '([0-9]{1,3}\.){3}[0-9]{1,3}'):5000"

hotswap: $(ARTIFACT_FOLDER)/$(BACKEND_ARTIFACT_NAME) examples/config/webuicfg.yaml
	@echo "make: replacing nms binary with new binary"
	lxc file push $(ARTIFACT_FOLDER)/$(BACKEND_ARTIFACT_NAME) nms/root/
	lxc file push examples/config/webuicfg.yaml nms/root/
	lxc exec nms -- docker cp ./webconsole nms:/bin/webconsole
	lxc exec nms -- docker exec nms pebble restart nms

logs:
	lxc exec nms -- docker logs nms --tail 20

clean:
	rm -rf $(BUILD_FOLDER)
	rm -rf $(ARTIFACT_FOLDER)
	-lxc stop nms
	-lxc delete nms

clean-vm:
	-lxc stop nms
	-lxc delete nms

$(BUILD_FOLDER)/$(NMS_ARTIFACT_NAME): $(NMS_FILES)
	@cd $(FRONTEND_DIR) && npm install && npm run build
	rm -rf $@
	mv $(FRONTEND_DIR)/out $@

$(ARTIFACT_FOLDER)/$(BACKEND_ARTIFACT_NAME): $(BACKEND_FILES) $(BUILD_FOLDER)/$(NMS_ARTIFACT_NAME)
	rm -rf $(BACKEND_DIR)/ui/frontend_files/*
	cp -R $(BUILD_FOLDER)/$(NMS_ARTIFACT_NAME)/* $(BACKEND_DIR)/ui/frontend_files
	cd $(BACKEND_DIR) && go build --tags ui -o $(BACKEND_ARTIFACT_NAME) ./server.go
	mv $(BACKEND_DIR)/$(BACKEND_ARTIFACT_NAME) $@

$(ARTIFACT_FOLDER)/$(ROCK_ARTIFACT_NAME): rockcraft.yaml $(NMS_FILES) $(BACKEND_FILES)
	@echo "make: building the TOSSI NMS rock"
	rm -f tossi-nms_*.rock
	rockcraft pack
	mv tossi-nms_*.rock $@
