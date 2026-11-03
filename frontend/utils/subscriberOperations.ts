import { apiPostDeviceGroup, getDeviceGroup, getDeviceGroups } from "@/utils/deviceGroupOperations";
import {is401UnauthorizedError, is404NotFoundError, is409ConflictError, OperationError, WebconsoleApiError } from "@/utils/errors";
import { SubscriberAuthData, SubscriberData, SubscriberId } from "@/components/types";
import { coreHeaders } from "@/utils/core";


function isValidSubscriberRawImsi(rawImsi: string): boolean {
  return /^[0-9]+$/.test(rawImsi);
}

export async function apiGetAllSubscribersIds(token: string): Promise<SubscriberId[]> {
  try {
    const response = await fetch(`/api/subscriber`, {
      method: "GET",
      headers: {
        "Authorization": "Bearer " + token, ...coreHeaders(),
        "Content-Type": "application/json",
      },
    });
    const respData = await response.json();
    if (!response.ok) {
      throw new WebconsoleApiError(response.status, respData.error);
    }
    return respData
  } catch (error) {
    console.error(`Error retrieving subscribers list: ${error}`);
    throw error;
  }
};

async function apiGetSubscriber(rawImsi: string, token: string): Promise<Response> {
  if (!isValidSubscriberRawImsi(rawImsi)) {
    throw new OperationError(`Error getting subscriber: Invalid imsi provided ${rawImsi}.`);
  }
  try {
    return await fetch(`/api/subscriber/imsi-${rawImsi}`, {
      method: "GET",
      headers: {
        "Authorization": "Bearer " + token, ...coreHeaders(),
        "Content-Type": "application/json",
      },
    });
  } catch (error) {
    console.error(`Error retrieving subscriber ${rawImsi}: ${error}`);
    throw error;
  }
};

async function apiPostSubscriber(rawImsi: string, subscriberData: SubscriberAuthData, token: string): Promise<void> {
  if (!isValidSubscriberRawImsi(rawImsi)) {
    throw new OperationError(`Error getting subscriber: Invalid imsi provided ${rawImsi}.`);
  }
  try {
    const response = await fetch(`/api/subscriber/imsi-${rawImsi}`, {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + token, ...coreHeaders(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(subscriberData),
    });
    if (!response.ok) {
      const respData = await response.json();
      throw new WebconsoleApiError(response.status, respData.error);
    }
  } catch (error) {
    console.error(`Error in POST subscriber ${rawImsi}: ${error}`);
    throw error;
  }
};

export async function deleteSubscriber(rawImsi: string, token: string): Promise<void> {
  if (!isValidSubscriberRawImsi(rawImsi)) {
    throw new OperationError(`Error deleting subscriber: Invalid imsi provided ${rawImsi}.`);
  }
  try {
    const response =  await fetch(`/api/subscriber/imsi-${rawImsi}`, {
      method: "DELETE",
      headers: {
        "Authorization": "Bearer " + token, ...coreHeaders(),
        "Content-Type": "application/json",
      },
    });
    if (!response.ok) {
      const respData = await response.json();
      throw new WebconsoleApiError(response.status, respData.error);
    }
  } catch (error) {
    console.error(`Error deleting subscriber ${rawImsi}: ${error}`);
    throw error;
  }
};

/** One SIM as the Subscribers list shows it, with its device group's slice, DNN and UE pool. No keys: they are read one
 *  SIM at a time, when an operator asks (getSubscriberKeys), so a list of thousands of SIMs is one request and never
 *  holds a secret. */
export type SubscriberRow = { rawImsi: string; plmn: string; deviceGroupName: string; networkSliceName: string; dnn: string; uePool: string };

export async function getSubscriberRows(token: string): Promise<SubscriberRow[]> {
  try {
    const ids = await apiGetAllSubscribersIds(token);
    const deviceGroups = await getDeviceGroups(token);
    return ids.map((s: SubscriberId) => {
      const rawImsi = s.ueId.split("-")[1] ?? s.ueId;
      // a SIM is in at most one device group
      const g = deviceGroups.find((d) => d.imsis?.includes(rawImsi));
      return {
        rawImsi,
        plmn: s.plmnID ?? "",
        deviceGroupName: g?.["group-name"] ?? "",
        networkSliceName: g?.["network-slice"] ?? "",
        dnn: g?.["ip-domain-expanded"]?.dnn ?? "",
        uePool: g?.["ip-domain-expanded"]?.["ue-ip-pool"] ?? "",
      };
    });
  } catch (error) {
    console.error(`Error retrieving subscribers: ${error}`);
    throw error;
  }
};

/** one SIM's keys (Ki, OPc, SQN), read only when an operator asks to see them */
export const getSubscriberKeys = (rawImsi: string, token: string) => getSubscriberAuthData(`imsi-${rawImsi}`, token);


async function getSubscriberAuthData(ueId: string, token: string): Promise<SubscriberAuthData> {
  try {
    const rawImsi = ueId.split("-")[1];
    const response = await apiGetSubscriber(rawImsi, token);
    if (!response.ok) {
      throw new WebconsoleApiError(response.status, `Error retrieving subscriber data for Imsi ${rawImsi}`);
    }
    const subscriberData: SubscriberData = await response.json();
    if (!subscriberData || !subscriberData.ueId || !subscriberData.AuthenticationSubscription) {
      console.error(`Subscriber data is invalid for IMSI ${rawImsi}`);
      throw new Error(`Invalid subscriber data for IMSI ${rawImsi}`);
    }

    const subscriberAuthData : SubscriberAuthData = {
      rawImsi: subscriberData.ueId.split("-")[1],
      opc: subscriberData.AuthenticationSubscription?.opc?.opcValue ?? "",
      key:  subscriberData.AuthenticationSubscription?.permanentKey?.permanentKeyValue ?? "",
      sequenceNumber: subscriberData.AuthenticationSubscription?.sequenceNumber ?? "" ,
    }
    return subscriberAuthData;
  } catch (error) {
    console.error(`Error retrieving subscriber authentication data for ${ueId}: ${error}`);
    throw error;
  }
};

export async function filterSubscribers(subscribers: string[], token: string): Promise<string[]> {
  try {
    const allSubscribers: SubscriberId[] = await apiGetAllSubscribersIds(token);
    const existingImsis = new Set(allSubscribers.map(sub => sub.ueId.split("-")[1]));

    return subscribers.filter(imsi => existingImsis.has(imsi));
  } catch (error) {
    console.error("Error retrieving subscribers:", error);
    throw error;
  }
}

async function doesSubscriberExist(rawImsi: string, token: string) : Promise<boolean>{
  try {
    const response = await apiGetSubscriber(rawImsi, token);
    if (response.ok) {
      return true;
    } else if (response.status === 404) {
      return false;
    } else {
      throw new WebconsoleApiError(response.status, `Error retrieving subscriber data for Imsi ${rawImsi}`);
    }
  } catch (error) {
    console.error("Error retrieving subscriber:", error);
    throw error;
  }
}

interface CreateSubscriberArgs {
  subscriberData: SubscriberAuthData;
  deviceGroupName: string;
  token: string
}

export async function createSubscriber({
  subscriberData,
  deviceGroupName,
  token
}: CreateSubscriberArgs) : Promise<void> {
  try {
    var existingDeviceGroupData = await getDeviceGroup(deviceGroupName, token);
    try {
      await apiPostSubscriber(subscriberData.rawImsi, subscriberData, token);
    } catch (error) {
      if (is409ConflictError(error)) {
        throw new OperationError(`Subscriber with IMSI ${subscriberData.rawImsi} already exists.`);
      }
      throw error;
    }

    if (!existingDeviceGroupData["imsis"].includes(subscriberData.rawImsi)) {
      existingDeviceGroupData["imsis"].push(subscriberData.rawImsi);
    }
    try {
      await apiPostDeviceGroup(deviceGroupName, existingDeviceGroupData, token);
    } catch (error) {
      if (is401UnauthorizedError(error)) throw error;
      // saved with its keys but in no device group, where it gets no session: not "nothing was added"
      const why = error instanceof WebconsoleApiError ? `the NMS backend refused it (${error.status})` : "the NMS backend did not answer";
      throw new OperationError(
        `SIM ${subscriberData.rawImsi} was added, but not put in ${deviceGroupName} (${why}): in no device group it gets no session. Move it into ${deviceGroupName} from the list.`,
      );
    }

  } catch (error) {
    console.error(`Failed to create subscriber ${subscriberData.rawImsi} : ${error}`);
    throw error;
  }
};


interface EditSubscriberArgs {
  imsi: string;
  previousDeviceGroup: string;
  newDeviceGroupName: string;
  token: string;
}

export async function editSubscriber({
  imsi,
  previousDeviceGroup,
  newDeviceGroupName,
  token
}: EditSubscriberArgs) : Promise<void> {
  try {
    var newDeviceGroupData = await getDeviceGroup(newDeviceGroupName, token);
    const exists = await doesSubscriberExist(imsi, token);
    if (!exists){
      throw new OperationError("Subscriber does not exist.");
    }
    // out of the old group first, then into the new one: a SIM in two groups has no one DNN and pool
    const takenOut = previousDeviceGroup !== newDeviceGroupName && (await updatePreviousDeviceGroup(imsi, previousDeviceGroup, token));
    if (!newDeviceGroupData.imsis.includes(imsi)) {
      newDeviceGroupData.imsis.push(imsi);
    }
    try {
      await apiPostDeviceGroup(newDeviceGroupName, newDeviceGroupData, token);
    } catch (error) {
      if (!takenOut) throw error;
      // taken out but not added: in no device group the SIM gets no session, so it goes back where it was
      const why = error instanceof WebconsoleApiError ? `the NMS backend refused it (${error.status})` : "the NMS backend did not answer";
      try {
        const old = await getDeviceGroup(previousDeviceGroup, token);
        if (!old.imsis.includes(imsi)) {
          old.imsis.push(imsi);
          await apiPostDeviceGroup(previousDeviceGroup, old, token);
        }
      } catch {
        throw new OperationError(
          `SIM ${imsi} was taken out of ${previousDeviceGroup} but not added to ${newDeviceGroupName} (${why}), and could not be put back: it is in no device group now and gets no session. Move it again, into either group.`,
        );
      }
      throw new OperationError(`SIM ${imsi} was not moved: ${why}. It is still in ${previousDeviceGroup}.`);
    }
  } catch (error) {
    console.error(`Failed to edit subscriber ${imsi} : ${error}`);
    throw error;
  }
};

/** takes the SIM out of its old device group; true when it was in it and is now out */
async function updatePreviousDeviceGroup(rawImsi: string, previousDeviceGroup: string, token: string) : Promise<boolean>{
  try{
    if (!previousDeviceGroup){
      return false;
    }
    var oldDeviceGroupData = await getDeviceGroup(previousDeviceGroup, token);
    if (oldDeviceGroupData){
      const index = oldDeviceGroupData.imsis.indexOf(rawImsi);
      if (index !== -1) {
        oldDeviceGroupData.imsis.splice(index, 1);
        await apiPostDeviceGroup(previousDeviceGroup, oldDeviceGroupData, token);
        return true;
      }
    }
    return false;
  }
  catch (error){
    if (is404NotFoundError(error)) {
      // the old device group is gone already: there is nothing to take the SIM out of
      return false;
    }
    console.error(`Failed to update device group ${previousDeviceGroup} : ${error}`);
    throw error;
  }
}
