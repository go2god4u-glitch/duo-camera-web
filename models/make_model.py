#!/usr/bin/env python3
"""MediaPipe BlazeFace(short range)의 tflite 에서 가중치만 꺼내 blazeface.bin 을 만든다.

실행: pip install tflite numpy && python3 make_model.py blaze_face_short_range.tflite
원본: https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/latest/blaze_face_short_range.tflite
라이선스: Apache License 2.0 (Google MediaPipe)

출력은 float16(리틀 엔디언)을 그래프 순서대로 이어 붙인 것이다. 합성곱마다 커널 다음에 편향이 온다.
구조는 ../blazeface.js 에 적혀 있으므로 여기에는 모양 정보가 없다.
"""
import sys
from pathlib import Path

import numpy as np
import tflite

model = tflite.Model.GetRootAsModel(Path(sys.argv[1]).read_bytes(), 0)
graph = model.Subgraphs(0)
ops = [graph.Operators(i) for i in range(graph.OperatorsLength())]


def code(op):
    c = model.OperatorCodes(op.OpcodeIndex())
    return max(c.BuiltinCode(), c.DeprecatedBuiltinCode())


# 펼쳐진 float32 텐서 번호 -> 원래의 float16 텐서 번호
half = {op.Outputs(0): op.Inputs(0) for op in ops if code(op) == tflite.BuiltinOperator.DEQUANTIZE}
parts = []
for op in ops:
    if code(op) not in (tflite.BuiltinOperator.CONV_2D, tflite.BuiltinOperator.DEPTHWISE_CONV_2D):
        continue
    for i in (op.Inputs(1), op.Inputs(2)):
        tensor = graph.Tensors(half[i])
        assert tensor.Type() == tflite.TensorType.FLOAT16
        parts.append(model.Buffers(tensor.Buffer()).DataAsNumpy().view('<f2'))

out = Path(__file__).resolve().parent / 'blazeface.bin'
out.write_bytes(np.concatenate(parts).tobytes())
print(out, sum(p.size for p in parts), '개')
