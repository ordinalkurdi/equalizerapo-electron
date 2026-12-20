#include "stdafx.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include "AsioDriver.h"

namespace eapo
{
namespace asio
{
bool isSupportedSampleType(ASIOSampleType type)
{
	switch (type)
	{
	case ASIOSTInt16LSB:
	case ASIOSTInt24LSB:
	case ASIOSTInt32LSB:
	case ASIOSTFloat32LSB:
	case ASIOSTFloat64LSB:
	case ASIOSTInt32LSB16:
	case ASIOSTInt32LSB18:
	case ASIOSTInt32LSB20:
	case ASIOSTInt32LSB24:
		return true;
	default:
		return false;
	}
}

namespace
{
	inline float clip(float v)
	{
		return (std::max)(-1.0f, (std::min)(1.0f, v));
	}

	// float -> integer with `bits` significant bits (sign included), rounded to nearest
	inline int32_t toInt(float v, int bits)
	{
		const double scale = (double)((1ull << (bits - 1)) - 1);
		return (int32_t)std::lrint(clip(v) * scale);
	}
}

void convertToAsio(const float* src, size_t stride, void* dst, ASIOSampleType type, unsigned frames)
{
	switch (type)
	{
	case ASIOSTFloat32LSB:
	{
		float* d = (float*)dst;
		for (unsigned i = 0; i < frames; i++)
			d[i] = src[i * stride];
		break;
	}
	case ASIOSTFloat64LSB:
	{
		double* d = (double*)dst;
		for (unsigned i = 0; i < frames; i++)
			d[i] = src[i * stride];
		break;
	}
	case ASIOSTInt16LSB:
	{
		int16_t* d = (int16_t*)dst;
		for (unsigned i = 0; i < frames; i++)
			d[i] = (int16_t)toInt(src[i * stride], 16);
		break;
	}
	case ASIOSTInt24LSB:
	{
		unsigned char* d = (unsigned char*)dst;
		for (unsigned i = 0; i < frames; i++)
		{
			const int32_t v = toInt(src[i * stride], 24);
			d[i * 3 + 0] = (unsigned char)(v & 0xff);
			d[i * 3 + 1] = (unsigned char)((v >> 8) & 0xff);
			d[i * 3 + 2] = (unsigned char)((v >> 16) & 0xff);
		}
		break;
	}
	case ASIOSTInt32LSB:
	{
		int32_t* d = (int32_t*)dst;
		for (unsigned i = 0; i < frames; i++)
		{
			const double v = (double)clip(src[i * stride]) * 2147483647.0;
			d[i] = (int32_t)std::llround(v);
		}
		break;
	}
	case ASIOSTInt32LSB16:
	case ASIOSTInt32LSB18:
	case ASIOSTInt32LSB20:
	case ASIOSTInt32LSB24:
	{
		// 32 bit container, the value sits in the low bits (sign extended)
		const int bits = type == ASIOSTInt32LSB16 ? 16 : type == ASIOSTInt32LSB18 ? 18 : type == ASIOSTInt32LSB20 ? 20 : 24;
		int32_t* d = (int32_t*)dst;
		for (unsigned i = 0; i < frames; i++)
			d[i] = toInt(src[i * stride], bits);
		break;
	}
	default:
		std::memset(dst, 0, (size_t)frames * 4); // unsupported: silence (callers check isSupportedSampleType first)
		break;
	}
}
}

std::vector<AsioDriverInfo> listAsioDrivers()
{
	std::vector<AsioDriverInfo> result;
	HKEY root = NULL;
	if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\ASIO", 0, KEY_READ, &root) != ERROR_SUCCESS)
		return result;

	for (DWORD i = 0;; i++)
	{
		wchar_t name[256];
		DWORD nameLen = 256;
		if (RegEnumKeyExW(root, i, name, &nameLen, NULL, NULL, NULL, NULL) != ERROR_SUCCESS)
			break;

		HKEY key = NULL;
		if (RegOpenKeyExW(root, name, 0, KEY_READ, &key) != ERROR_SUCCESS)
			continue;
		wchar_t clsidText[96] = {};
		DWORD size = sizeof(clsidText) - sizeof(wchar_t);
		DWORD type = 0;
		const bool ok = RegQueryValueExW(key, L"CLSID", NULL, &type, (LPBYTE)clsidText, &size) == ERROR_SUCCESS && type == REG_SZ;
		RegCloseKey(key);

		AsioDriverInfo info;
		if (ok && SUCCEEDED(CLSIDFromString(clsidText, &info.clsid)))
		{
			info.name = name;
			result.push_back(info);
		}
	}
	RegCloseKey(root);

	std::sort(result.begin(), result.end(), [](const AsioDriverInfo& a, const AsioDriverInfo& b) { return _wcsicmp(a.name.c_str(), b.name.c_str()) < 0; });
	return result;
}
}
