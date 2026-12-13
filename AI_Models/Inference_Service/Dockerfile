# Inference Service image (build context = AI_Models/):
#   docker build -f Inference_Service/Dockerfile -t garageos-inference:1 .
# The model packages are NOT baked in: mount them read-only at /models/plate, /models/face and /models/liveness (see
# Deploy/Inference_Compose.yml), so a new model version is a folder swap + restart, and the image never holds station data.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 \
    PLATE_PACKAGE_DIR=/models/plate FACE_PACKAGE_DIR=/models/face LIVENESS_PACKAGE_DIR=/models/liveness ORT_THREADS=2
# OpenCV headless still needs libGL-free glib bits
RUN apt-get update && apt-get install -y --no-install-recommends libglib2.0-0 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY Inference_Service/Requirements.txt /app/Inference_Service/Requirements.txt
RUN pip install -r /app/Inference_Service/Requirements.txt
COPY Common_Utils/Kuwait_Plate_Layout.py Common_Utils/Plate_Normalizer.py /app/Common_Utils/
COPY Inference_Service/Inference_Main.py Inference_Service/Model_Router.py Inference_Service/Plate_Reader.py \
     Inference_Service/Face_Checker.py /app/Inference_Service/

# never run as root; the code folder is read-only for this user
RUN useradd --system --uid 10001 --no-create-home inference
USER 10001
WORKDIR /app/Inference_Service
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8090/health', timeout=4).status == 200 else 1)"
# INFERENCE_KEY comes from the environment / secret store (the service refuses to start without it)
CMD ["uvicorn", "Inference_Main:app", "--host", "0.0.0.0", "--port", "8090", "--workers", "2", "--no-server-header"]
