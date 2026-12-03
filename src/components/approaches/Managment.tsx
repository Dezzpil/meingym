"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import Loader from "@/components/Loader";
import { ApproachesManagementElement } from "@/components/approaches/ManagmentElement";
import {
  handleCreateNewApproachesGroup,
  handleUpdateApproachGroup,
} from "@/app/approaches/actions";
import type { Approach, ApproachesGroup, Purpose } from "@prisma/client";
import { ApproachData } from "@/core/approaches";
import { SetsStatsForApproachGroup } from "@/components/SetsStats";
import App from "next/app";

type Props = {
  create?: {
    purpose: Purpose;
    actionPurposeId: number;
  };
  update?: {
    groupId: number;
    trainingId: number;
  };
  actionId: number;
  approachGroup: ApproachesGroup & { Approaches: Approach[] };
  isDurationBased?: boolean;
  durationParamLabel?: string | null;
  durationParamUnit?: string | null;
};

function _pickApproachData(a: Approach) {
  return {
    count: a.count,
    weight: a.weight,
    priority: a.priority,
    isBoost: a.isBoost,
  };
}

export function ApproachesManagement({
  create,
  update,
  actionId,
  approachGroup,
  isDurationBased,
  durationParamLabel,
  durationParamUnit,
}: Props) {
  const currentData = useMemo(() => {
    const data: ApproachData[] = [];
    approachGroup.Approaches.map((a) => {
      data.push(_pickApproachData(a));
    });
    return data;
  }, [approachGroup.Approaches]);

  const [data, setData] = useState<ApproachData[]>(currentData);

  useEffect(() => {
    const data: ApproachData[] = [];
    approachGroup.Approaches.map((a) => {
      data.push(_pickApproachData(a));
    });
    setData(data);
  }, [approachGroup.Approaches]);

  const add = useCallback(() => {
    const last = data.length > 0 ? data[data.length - 1] : null;
    let newOne = { count: 1, weight: 0, priority: 0 };
    if (isDurationBased) {
      // для длительности копируем секунды и параметр как есть (без «вес+5 / повторы-4»)
      newOne = last
        ? { count: last.count, weight: last.weight, priority: last.priority + 1 }
        : { count: 30, weight: 0, priority: 0 };
    } else if (last) {
      newOne = {
        count: Math.max(last.count - 4, 1),
        weight: last.weight + 5,
        priority: last.priority + 1,
      };
    }
    data.push(newOne);
    const newData: ApproachData[] = [];
    for (const item of data) {
      newData.push(item);
    }
    setData(newData);
  }, [data, isDurationBased]);

  const remove = useCallback(
    (priority: number) => {
      let removedItem: ApproachData | null = null;
      const newData: ApproachData[] = [];
      for (const item of data) {
        if (item.priority === priority) {
          removedItem = item;
          continue;
        }
        newData.push(item);
      }
      setData(newData);
    },
    [data],
  );

  const [error, setError] = useState<null | string>(null);
  const [handling, setHandling] = useState<boolean>(false);
  const submit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      setError(null);
      setHandling(true);
      try {
        if (create) {
          await handleCreateNewApproachesGroup(
            create.purpose,
            create.actionPurposeId,
            data,
            actionId,
          );
        }
        if (update) {
          const result = await handleUpdateApproachGroup(
            update.groupId,
            data,
            update.trainingId,
          );
          if (!result.ok) {
            setError(result.error);
          }
        }
      } catch (e: any) {
        setError(e.message);
      }
      setHandling(false);
    },
    [actionId, create, data, update],
  );

  return !data ? (
    <Loader />
  ) : (
    <>
      {data && (
        <form onSubmit={submit}>
          <div>
            {data.map((d) => (
              <div key={d.priority} className="col-12 mb-2">
                <ApproachesManagementElement
                  elem={d}
                  onChange={() => {}}
                  onRemove={remove}
                  isDurationBased={isDurationBased}
                  durationParamLabel={durationParamLabel}
                  durationParamUnit={durationParamUnit}
                />
              </div>
            ))}
          </div>
          <div className="row">
            <SetsStatsForApproachGroup
              group={approachGroup}
              className="col-lg-6 col-md-12 mb-3"
              isDurationBased={isDurationBased}
              durationParamLabel={durationParamLabel}
            />
            <div className="col-lg-6 col-md-12 d-flex gap-3 justify-content-end">
              <button className="btn btn-primary" disabled={handling}>
                Сохранить
              </button>
              <button type="button" className="btn btn-light" onClick={add}>
                Добавить подход
              </button>
            </div>
          </div>
          {error && <div className="mb-2 alert alert-danger">{error}</div>}
        </form>
      )}
    </>
  );
}
